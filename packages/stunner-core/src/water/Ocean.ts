// Ocean: a subdivided horizontal plane whose vertex heights are animated each
// frame by a sum of directional sine waves (the standard "sum-of-sines"
// approximation; visually similar to a low-resolution Tessendorf surface).
//
// This is a phase-1 implementation that runs entirely on the CPU. The current
// renderer owns the mesh's GPU vertex buffer and only re-uploads when the
// caller bumps `MeshGeometry.version`, so true GPU FFT-into-vertex-buffer is
// not yet possible — that arrives in phase 2 alongside a custom material
// fragment hook (which also unlocks refraction, sky-reflection blends, etc).
//
// The factory shape (mesh + per-frame `update`) is the same one we'll keep
// when the internals move to compute, so callers (e.g. the hills demo) won't
// have to change.

import type { MeshGeometry } from '../renderer/mesh/MeshTypes';
import { VERTEX_STRIDE_BYTES } from '../renderer/mesh/MeshTypes';
import type { PbrMaterial } from '../renderer/mesh/MaterialTypes';
import { createDefaultMaterial } from '../renderer/mesh/MaterialTypes';
import type { Mat4, SceneMeshInstance } from '../renderer/mesh/SceneTypes';
import { mat4Identity } from '../renderer/mesh/SceneTypes';
import { createPlane } from '../renderer/mesh/MeshFactory';

const F32_PER_VERTEX = VERTEX_STRIDE_BYTES / 4;
// Position is at offset 0, normal at offset 3 (in floats).
const POS_OFFSET = 0;
const NORMAL_OFFSET = 3;
// Earth gravity in m/s² — used for the deep-water dispersion ω = √(g·k).
const GRAVITY = 9.81;

export type OceanOptions = {
  /**
   * Tile size in world units along X and Z. The mesh is centred at the origin
   * in the XZ plane; combine with `centerXZ` / `mesh.transform` to position it.
   */
  size: number;
  /**
   * Number of plane subdivisions along each axis. The vertex count is
   * `(segments + 1)^2`; per-frame work scales linearly with vertex count, so
   * ~96 is a sensible default that comfortably hits 60 fps on integrated GPUs
   * for the wave count below.
   */
  segments?: number;
  /**
   * World-space Y at which the calm water sits. Mesh is translated by this
   * along Y; per-vertex wave displacement is added on top.
   */
  height?: number;
  /**
   * Wind direction in degrees. `0` is +X, `90` is +Z (clockwise looking
   * down). Most wave energy travels in this direction.
   */
  windDirectionDegrees?: number;
  /**
   * Wind speed in m/s. Drives the master amplitude (waves grow with the
   * square of wind speed in deep-water theory; we use a milder scaling that
   * stays bounded for usable HUD ranges).
   */
  windSpeed?: number;
  /**
   * Master amplitude multiplier. Final per-wave amplitudes are this scalar
   * times a wavelength-based weighting; tweak when the visual is too tame
   * or the surface is exploding.
   */
  amplitude?: number;
  /**
   * Number of summed wave components. More waves = richer surface at higher
   * CPU cost. 6 is a balanced default; below 4 the surface looks repetitive,
   * above 10 the cost on a 96² mesh starts mattering.
   */
  waveCount?: number;
  /**
   * Largest wavelength in the spectrum. Defaults to half the tile size so
   * dominant swells are clearly visible across the surface.
   */
  wavelengthMax?: number;
  /**
   * Smallest wavelength in the spectrum. Defaults to one-twelfth of the tile
   * size; going below ~2 segments per wavelength produces aliasing.
   */
  wavelengthMin?: number;
  /**
   * Maximum angular spread of wave directions away from the wind direction,
   * in degrees. `0` = all waves travel exactly downwind; `60` is a realistic
   * "spread" for a moderate sea.
   */
  directionalSpreadDegrees?: number;
  /**
   * Optional pre-built material. When omitted, a default water material is
   * generated (low roughness, slight blue tint, opaque). Refraction and
   * scene-reflection compositing arrive in phase 2.
   */
  material?: PbrMaterial;
  /** Optional name for the auto-generated material. */
  materialName?: string;
  /**
   * Optional deterministic seed for the per-wave random phase / direction
   * jitter. Defaults to `1` so reloads look identical.
   */
  seed?: number;
};

/**
 * One pre-baked wave component. We store the per-wave constants once and
 * reuse them across vertices and frames; only `t` changes per frame.
 */
type WaveComponent = {
  /** Wave-vector x component (= k * dirX). */
  kx: number;
  /** Wave-vector z component. */
  kz: number;
  /** Magnitude of the wave vector — `√(kx² + kz²)` cached for normalisation. */
  k: number;
  /** Wind-aligned dispersion: ω = √(g·k). */
  omega: number;
  /** Per-vertex amplitude in metres. */
  amplitude: number;
  /** Constant phase offset. */
  phase: number;
};

/** Default water material: chrome-blue, mostly smooth, no shadow casting. */
const buildDefaultWaterMaterial = (name: string): PbrMaterial => {
  const material = createDefaultMaterial({ name });
  // Deep-ocean blue. The fragment path lights this with the environment map
  // so picking a value that's already a bit dark prevents the surface from
  // washing out under bright IBL. Phase 2 will replace this with a proper
  // Fresnel sky-reflection blend.
  material.baseColor = [0.012, 0.06, 0.09, 1];
  material.metallic = 0;
  // Glossy but not perfectly mirror-smooth — keeps the specular lobe visible
  // even at oblique angles before we have a real Fresnel term.
  material.roughness = 0.08;
  material.clearCoatFactor = 0.6;
  material.clearCoatRoughness = 0.05;
  // Casting shadows from a flat dynamic surface usually looks wrong; the
  // user can opt back in by passing their own material.
  material.castsShadows = false;
  material.receivesShadows = true;
  return material;
};

/**
 * Tiny mulberry32 PRNG so wave seeding is deterministic and reload-stable
 * without pulling in a dependency. Output in [0, 1).
 */
const makeRng = (seed: number): (() => number) => {
  let s = (seed | 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * Pre-bake the wave spectrum from the user's wind / amplitude knobs.
 *
 * Wavelengths are spaced log-uniformly from `wavelengthMax` down to
 * `wavelengthMin`. Per-wave amplitudes follow a `√λ` weighting (longer
 * waves carry more energy — the same trend as the Phillips spectrum, just
 * heavily simplified) before being scaled by the master amplitude and a
 * mild `windSpeed` factor.
 */
const buildWaves = (
  waveCount: number,
  wavelengthMax: number,
  wavelengthMin: number,
  windDirectionDegrees: number,
  windSpeed: number,
  amplitude: number,
  directionalSpreadDegrees: number,
  rng: () => number,
): WaveComponent[] => {
  const windRad = (windDirectionDegrees * Math.PI) / 180;
  const spreadRad = (directionalSpreadDegrees * Math.PI) / 180;
  // Wind-speed factor: scales smoothly so 0 → flat, ~10 m/s → unity, capped
  // so big slider values don't blow up the mesh.
  const windFactor = Math.min(2, windSpeed / 10);
  const lambdaMaxLog = Math.log(wavelengthMax);
  const lambdaMinLog = Math.log(Math.max(0.001, wavelengthMin));
  const waves: WaveComponent[] = [];
  for (let i = 0; i < waveCount; i += 1) {
    const t = waveCount === 1 ? 0 : i / (waveCount - 1);
    const lambda = Math.exp(lambdaMaxLog + (lambdaMinLog - lambdaMaxLog) * t);
    const k = (2 * Math.PI) / lambda;
    // Spread direction symmetrically around the wind, plus a small per-wave
    // jitter so successive waves aren't perfectly evenly fanned.
    const spreadFraction = waveCount === 1 ? 0 : (i / (waveCount - 1)) * 2 - 1;
    const jitter = (rng() - 0.5) * spreadRad * 0.2;
    const angle = windRad + spreadFraction * spreadRad + jitter;
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    // Per-wave amplitude: base `amplitude * √(λ / λ_max)` (longer wave =
    // bigger), modulated by wind factor and a small random jitter.
    const baseAmp = amplitude * Math.sqrt(lambda / wavelengthMax) * windFactor;
    const ampJitter = 0.6 + rng() * 0.4;
    const waveAmp = baseAmp * ampJitter;
    waves.push({
      kx: k * dirX,
      kz: k * dirZ,
      k,
      omega: Math.sqrt(GRAVITY * k),
      amplitude: waveAmp,
      phase: rng() * Math.PI * 2,
    });
  }
  return waves;
};

/**
 * Animated water surface. Lifecycle:
 *
 *   const ocean = new Ocean({ size: 100, ... });
 *   scene.meshes.push(ocean.mesh);
 *   // each frame:
 *   ocean.update(timeSeconds);
 *
 * The factory mutates `mesh.geometry.vertices` in place and bumps
 * `geometry.version` so the renderer re-uploads the vertex buffer. Normals
 * are recomputed analytically from the wave gradients, so lighting tracks the
 * surface without a separate `recomputeFlatNormals` pass.
 */
export class Ocean {
  /** Push this into `RenderScene.meshes`. */
  readonly mesh: SceneMeshInstance;

  // Cached references so update() doesn't re-derive them every frame.
  private readonly geometry: MeshGeometry;
  private readonly transform: Mat4;
  /**
   * Frozen base XZ for every vertex (alternating x, z). Choppy / future
   * horizontal displacement is applied relative to these so successive
   * frames don't accumulate drift.
   */
  private readonly baseXZ: Float32Array;

  // Frozen wave spectrum. Rebuild via `setOptions` when wind/amplitude change.
  private waves: WaveComponent[];

  // Persisted option fields so partial setOptions() calls work without
  // forcing the caller to re-supply everything.
  private size: number;
  private segments: number;
  private heightY: number;
  private windDirectionDegrees: number;
  private windSpeed: number;
  private amplitude: number;
  private waveCount: number;
  private wavelengthMax: number;
  private wavelengthMin: number;
  private directionalSpreadDegrees: number;
  private seed: number;

  constructor(options: OceanOptions) {
    this.size = options.size;
    this.segments = Math.max(1, options.segments ?? 96);
    this.heightY = options.height ?? 0;
    this.windDirectionDegrees = options.windDirectionDegrees ?? 0;
    this.windSpeed = options.windSpeed ?? 8;
    this.amplitude = options.amplitude ?? 0.4;
    this.waveCount = Math.max(1, Math.floor(options.waveCount ?? 6));
    this.wavelengthMax = options.wavelengthMax ?? this.size * 0.5;
    this.wavelengthMin = options.wavelengthMin ?? this.size / 12;
    this.directionalSpreadDegrees = options.directionalSpreadDegrees ?? 35;
    this.seed = options.seed ?? 1;

    this.geometry = createPlane({
      width: this.size,
      depth: this.size,
      widthSegments: this.segments,
      depthSegments: this.segments,
    });
    // Plane normals start as +Y; we'll overwrite them every frame.
    this.geometry.version = 0;

    // Cache the rest position so wave displacement is always relative to it.
    const vertexCount = this.geometry.vertexCount;
    this.baseXZ = new Float32Array(vertexCount * 2);
    for (let v = 0; v < vertexCount; v += 1) {
      const base = v * F32_PER_VERTEX;
      this.baseXZ[v * 2 + 0] = this.geometry.vertices[base + 0];
      this.baseXZ[v * 2 + 1] = this.geometry.vertices[base + 2];
    }

    this.waves = buildWaves(
      this.waveCount,
      this.wavelengthMax,
      this.wavelengthMin,
      this.windDirectionDegrees,
      this.windSpeed,
      this.amplitude,
      this.directionalSpreadDegrees,
      makeRng(this.seed),
    );

    const material =
      options.material ?? buildDefaultWaterMaterial(options.materialName ?? 'water');

    this.transform = mat4Identity();
    this.transform[13] = this.heightY;

    this.mesh = {
      geometry: this.geometry,
      material,
      transform: this.transform,
    };

    // Run one update at t=0 so the mesh is in a non-flat state before the
    // first frame draws (avoids a one-frame "calm sea" pop).
    this.update(0);
  }

  /**
   * Recompute per-vertex height + normal for the current `timeSeconds`.
   * Mutates `geometry.vertices` in place and bumps `geometry.version` so the
   * renderer re-uploads the vertex buffer.
   *
   * Cost is O(vertices × waves) per frame. With the defaults
   * (96² verts × 6 waves) this is ~56k inner iterations — well under 5 ms
   * on a modern desktop CPU.
   */
  update(timeSeconds: number): void {
    const verts = this.geometry.vertices;
    const baseXZ = this.baseXZ;
    const waves = this.waves;
    const waveCount = waves.length;
    const vertexCount = this.geometry.vertexCount;
    const t = timeSeconds;

    for (let v = 0; v < vertexCount; v += 1) {
      const x = baseXZ[v * 2 + 0];
      const z = baseXZ[v * 2 + 1];
      let height = 0;
      // Gradient of height — used to derive the surface normal analytically.
      let dHdX = 0;
      let dHdZ = 0;
      for (let w = 0; w < waveCount; w += 1) {
        const wave = waves[w];
        // Wave equation: h = A·sin(k·(d·x) − ω·t + φ).
        const arg = wave.kx * x + wave.kz * z - wave.omega * t + wave.phase;
        const s = Math.sin(arg);
        const c = Math.cos(arg);
        height += wave.amplitude * s;
        // ∂h/∂x = A·kx·cos(arg); same for z.
        dHdX += wave.amplitude * wave.kx * c;
        dHdZ += wave.amplitude * wave.kz * c;
      }
      const base = v * F32_PER_VERTEX;
      // X / Z stay at the rest position (no horizontal choppy yet).
      verts[base + POS_OFFSET + 0] = x;
      verts[base + POS_OFFSET + 1] = height;
      verts[base + POS_OFFSET + 2] = z;
      // Surface normal: n = normalize(−∂h/∂x, 1, −∂h/∂z).
      const nx = -dHdX;
      const ny = 1;
      const nz = -dHdZ;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      verts[base + NORMAL_OFFSET + 0] = nx * invLen;
      verts[base + NORMAL_OFFSET + 1] = ny * invLen;
      verts[base + NORMAL_OFFSET + 2] = nz * invLen;
    }
    // Renderer detects this and re-uploads the vertex buffer.
    this.geometry.version = (this.geometry.version ?? 0) + 1;
  }

  /**
   * Update one or more options. Wave-spectrum fields trigger a rebuild of
   * the wave table; `height` only updates the mesh transform (cheap).
   * Geometry resolution / size cannot be changed after construction —
   * dispose and rebuild for those.
   */
  setOptions(
    next: Partial<
      Omit<OceanOptions, 'size' | 'segments' | 'material' | 'materialName' | 'seed'>
    >,
  ): void {
    if (next.height !== undefined) {
      this.heightY = next.height;
      this.transform[13] = this.heightY;
    }

    let spectrumDirty = false;
    if (next.windDirectionDegrees !== undefined) {
      this.windDirectionDegrees = next.windDirectionDegrees;
      spectrumDirty = true;
    }
    if (next.windSpeed !== undefined) {
      this.windSpeed = next.windSpeed;
      spectrumDirty = true;
    }
    if (next.amplitude !== undefined) {
      this.amplitude = next.amplitude;
      spectrumDirty = true;
    }
    if (next.waveCount !== undefined) {
      this.waveCount = Math.max(1, Math.floor(next.waveCount));
      spectrumDirty = true;
    }
    if (next.wavelengthMax !== undefined) {
      this.wavelengthMax = next.wavelengthMax;
      spectrumDirty = true;
    }
    if (next.wavelengthMin !== undefined) {
      this.wavelengthMin = next.wavelengthMin;
      spectrumDirty = true;
    }
    if (next.directionalSpreadDegrees !== undefined) {
      this.directionalSpreadDegrees = next.directionalSpreadDegrees;
      spectrumDirty = true;
    }

    if (spectrumDirty) {
      this.waves = buildWaves(
        this.waveCount,
        this.wavelengthMax,
        this.wavelengthMin,
        this.windDirectionDegrees,
        this.windSpeed,
        this.amplitude,
        this.directionalSpreadDegrees,
        // Reuse the same seed so changing wind/amplitude doesn't reshuffle
        // every wave's phase — only the cadence and angle change.
        makeRng(this.seed),
      );
    }
  }
}
