// Ocean: a GPU-driven animated water surface with realistic shading.
//
// Architecture (phase 2):
//
//   1. CPU side bakes a wave spectrum (sum of N directional sines) into a
//      small storage buffer. Wind / amplitude HUD knobs trigger a re-bake;
//      everything else is GPU.
//   2. A `pre-scene` compute stage evaluates the spectrum at every cell of
//      a `gridResolution × gridResolution` grid and writes (displacement +
//      surface normal) into a single storage buffer (`oceanField`).
//   3. A `pre-post` render stage:
//      a. Copies the renderer's `scene-hdr` texture into a privately-owned
//         `sceneHdrCopy` texture (matched format, lazily resized).
//      b. Runs a bespoke render pipeline that draws a flat XZ grid mesh
//         (vertex buffer = per-vertex UV; world XZ derived from UV + tile
//         size). The vertex shader bilinear-samples `oceanField` to displace
//         the surface and pull a smooth normal. The fragment shader does
//         the realistic-water shading model from
//         https://barthpaleologue.github.io/Blog/posts/ocean-simulation-webgpu/
//         — Schlick Fresnel, scene-color refraction sample, procedural sky
//         reflection (matching the engine's sun + horizon model), and a
//         direct-sun specular highlight.
//
// The compute kernel is currently sum-of-sines on the GPU — same math as
// the previous CPU implementation but parallelised. The stable interface
// (a `gridRes² × 2 vec4f` storage buffer of displacement + normal) is
// designed so the kernel can be swapped for a Tessendorf IFFT later
// without touching the render pipeline (phase 2B).
//
// Public surface:
//
//   const ocean = new Ocean({ size: 100, height: 0.5, ... });
//   engineOptions.webGpuStages = [...other, ...ocean.stages];
//   // mutate spectrum cheaply:
//   ocean.setOptions({ amplitude: 0.6, windSpeed: 12 });
//   // tear down:
//   ocean.dispose();
//
// Ocean does NOT participate in the standard scene-mesh draw path —
// `scene.meshes` should not contain anything from Ocean. The water draws
// itself from its own pre-post stage, after all opaque + transparent scene
// geometry has settled into `scene-hdr`.

import type {
  WebGpuStage,
  WebGpuStageContext,
} from '../renderer/post/WebGpuPostGraph';
import { createDefaultWaterMaterial, type WaterMaterial } from './WaterTypes';

const GRAVITY = 9.81;
const MAX_WAVES = 64;
const WAVE_STRIDE_FLOATS = 8; // 2 vec4 per wave (see WAVE_SPECTRUM_WGSL).
const WORKGROUP_SIZE = 8;
const FIELD_FLOATS_PER_CELL = 8; // 2 vec4 per cell (displacement + normal).
const WATER_UNIFORM_FLOAT_COUNT = 24;
const TIDE_UNIFORM_FLOAT_COUNT = 8;

export type OceanOptions = {
  /** Tile size in world units (XZ). The plane is centred at the origin. */
  size: number;
  /**
   * Vertex/sample resolution along each axis. Vertex count is
   * `(gridResolution + 1)²`. 256 ≈ 65k verts, ~0.4m per cell at size 100.
   */
  gridResolution?: number;
  /** Calm-water Y in world units. Vertex displacement is added on top. */
  height?: number;
  /** Wind direction in degrees. 0 = +X, 90 = +Z. */
  windDirectionDegrees?: number;
  /** Wind speed in m/s. Drives master amplitude. */
  windSpeed?: number;
  /** Master amplitude multiplier. */
  amplitude?: number;
  /** Number of summed wave components (capped at MAX_WAVES = 64). */
  waveCount?: number;
  /** Largest wavelength in the spectrum. Defaults to size × 0.5. */
  wavelengthMax?: number;
  /** Smallest wavelength in the spectrum. Defaults to size / 12. */
  wavelengthMin?: number;
  /** Max angular spread of wave directions away from wind, degrees. */
  directionalSpreadDegrees?: number;
  /** Optional water material; defaults to `createDefaultWaterMaterial()`. */
  material?: WaterMaterial;
  /** Deterministic PRNG seed for wave direction/phase jitter. */
  seed?: number;
};

type WaveComponent = {
  kx: number;
  kz: number;
  omega: number;
  amplitude: number;
  phase: number;
};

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
  const windFactor = Math.min(2, windSpeed / 10);
  const lambdaMaxLog = Math.log(wavelengthMax);
  const lambdaMinLog = Math.log(Math.max(0.001, wavelengthMin));
  const waves: WaveComponent[] = [];
  for (let i = 0; i < waveCount; i += 1) {
    const t = waveCount === 1 ? 0 : i / (waveCount - 1);
    const lambda = Math.exp(lambdaMaxLog + (lambdaMinLog - lambdaMaxLog) * t);
    const k = (2 * Math.PI) / lambda;
    const spreadFraction = waveCount === 1 ? 0 : (i / (waveCount - 1)) * 2 - 1;
    const jitter = (rng() - 0.5) * spreadRad * 0.2;
    const angle = windRad + spreadFraction * spreadRad + jitter;
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    const baseAmp = amplitude * Math.sqrt(lambda / wavelengthMax) * windFactor;
    const ampJitter = 0.6 + rng() * 0.4;
    waves.push({
      kx: k * dirX,
      kz: k * dirZ,
      omega: Math.sqrt(GRAVITY * k),
      amplitude: baseAmp * ampJitter,
      phase: rng() * Math.PI * 2,
    });
  }
  return waves;
};

// ── WGSL ──────────────────────────────────────────────────────────────────

// Compute kernel: sum-of-sines per cell. Writes one (displacement, normal)
// pair per grid cell into a tightly-packed storage buffer. The render
// pipeline reads the same buffer; bilinear interpolation between cells
// happens manually in the vertex shader.
const OCEAN_COMPUTE_SHADER = /* wgsl */ `
struct Wave {
  k: vec4f,           // kx, kz, omega, amplitude
  phase: vec4f,       // phase, _, _, _
};

struct TideUniforms {
  time: f32,
  waveCount: f32,
  gridRes: f32,
  tileSize: f32,
  _pad0: f32, _pad1: f32, _pad2: f32, _pad3: f32,
};

@group(0) @binding(0) var<storage, read> waves: array<Wave>;
@group(0) @binding(1) var<storage, read_write> field: array<vec4f>;
@group(0) @binding(2) var<uniform> tide: TideUniforms;

@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3u) {
  let res = u32(tide.gridRes);
  if (gid.x >= res || gid.y >= res) { return; }

  // World XZ for this cell's "rest" position. Cells are evenly spaced over
  // [-tileSize/2, +tileSize/2] in both axes; vertex 0 sits at the corner.
  let cellsF = max(1.0, tide.gridRes - 1.0);
  let u = f32(gid.x) / cellsF;
  let v = f32(gid.y) / cellsF;
  let half = tide.tileSize * 0.5;
  let x = u * tide.tileSize - half;
  let z = v * tide.tileSize - half;

  var height = 0.0;
  var dHdX = 0.0;
  var dHdZ = 0.0;
  let count = u32(tide.waveCount);
  for (var w: u32 = 0u; w < count; w = w + 1u) {
    let wave = waves[w];
    let kx = wave.k.x;
    let kz = wave.k.y;
    let omega = wave.k.z;
    let amp = wave.k.w;
    let phase = wave.phase.x;
    let arg = kx * x + kz * z - omega * tide.time + phase;
    let s = sin(arg);
    let c = cos(arg);
    height = height + amp * s;
    dHdX = dHdX + amp * kx * c;
    dHdZ = dHdZ + amp * kz * c;
  }

  // Surface normal n = normalize(-∂h/∂x, 1, -∂h/∂z).
  let n = normalize(vec3f(-dHdX, 1.0, -dHdZ));

  let cellIndex = (gid.y * res + gid.x);
  field[cellIndex * 2u + 0u] = vec4f(0.0, height, 0.0, 0.0);  // displacement.xyz, foam
  field[cellIndex * 2u + 1u] = vec4f(n.x, n.y, n.z, 0.0);     // normal, _
}
`;

// Render shader: vertex displaces a flat XZ grid; fragment composites
// Fresnel-mixed sky reflection + scene-color refraction + sun specular.
const OCEAN_RENDER_SHADER = /* wgsl */ `
// Mirror of the renderer's FrameUniforms struct (see
// SCENE_UNIFORMS_WGSL in WebGpuPostGraph.ts). Stage authors are responsible
// for keeping this in sync; the renderer exposes the buffer at
// stageResources['scene-frame-uniforms'].
struct FrameUniforms {
  time: f32, width: f32, height: f32, _pad0: f32,
  cameraPosition: vec3f, _pad1: f32,
  cameraForward: vec3f, _pad2: f32,
  cameraRight: vec3f, _pad3: f32,
  cameraUp: vec3f, _pad4: f32,
  cameraFovY: f32, cameraNear: f32, cameraFar: f32, shadowsEnabled: f32,
  fogEnabled: f32, fogDensity: f32, fogStartDistance: f32, fogEndDistance: f32,
  fogColor: vec3f, fogHeightFalloff: f32,
  keyLightDir: vec3f, directionalLightingEnabled: f32,
  keyLightColor: vec3f, keyLightSourceVisible: f32,
  shadowReceiverHeight: f32, shadowReceiverBand: f32, pointShadowStrength: f32, pointShadowSoftness: f32,
  spotShadowSoftness: f32, areaShadowSoftness: f32, skyHorizonBlendStart: f32, skyHorizonBlendEnd: f32,
  skyHorizonFogInfluence: f32, skyGroundLift: f32, keyLightSourceSize: f32, keyLightSourceEmissive: f32,
  skyColorAboveHorizon: vec3f, _pad8: f32,
  skyColorBelowHorizon: vec3f, _pad9: f32,
  skyHorizonFogColor: vec3f, keyLightSourceEdgeSoftness: f32,
  globalIllumination: vec4f,
};

struct WaterUniforms {
  // tile placement
  tileSize: f32, halfTile: f32, baseHeight: f32, gridRes: f32,
  // material
  deepColor: vec3f, fresnelF0: f32,
  shallowColor: vec3f, reflectionStrength: f32,
  reflectionTint: vec3f, refractionStrength: f32,
  specularExponent: f32, specularIntensity: f32, _padA: f32, _padB: f32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> water: WaterUniforms;
@group(0) @binding(2) var<storage, read> field: array<vec4f>;
@group(0) @binding(3) var sceneCopy: texture_2d<f32>;
@group(0) @binding(4) var sceneSampler: sampler;

struct VsOut {
  @builtin(position) clipPos: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) viewZ: f32,
};

struct FieldSample { disp: vec4f, normal: vec4f };

fn cellIndex(ix: i32, iy: i32, res: i32) -> i32 {
  let cx = clamp(ix, 0, res - 1);
  let cy = clamp(iy, 0, res - 1);
  return cy * res + cx;
}

fn sampleField(uv: vec2f) -> FieldSample {
  let res = i32(water.gridRes);
  let cellsF = max(1.0, water.gridRes - 1.0);
  let fx = clamp(uv.x, 0.0, 1.0) * cellsF;
  let fz = clamp(uv.y, 0.0, 1.0) * cellsF;
  let i0 = i32(floor(fx));
  let j0 = i32(floor(fz));
  let i1 = min(i0 + 1, res - 1);
  let j1 = min(j0 + 1, res - 1);
  let tx = fx - f32(i0);
  let tz = fz - f32(j0);

  let c00 = u32(cellIndex(i0, j0, res));
  let c10 = u32(cellIndex(i1, j0, res));
  let c01 = u32(cellIndex(i0, j1, res));
  let c11 = u32(cellIndex(i1, j1, res));

  let d00 = field[c00 * 2u + 0u]; let n00 = field[c00 * 2u + 1u];
  let d10 = field[c10 * 2u + 0u]; let n10 = field[c10 * 2u + 1u];
  let d01 = field[c01 * 2u + 0u]; let n01 = field[c01 * 2u + 1u];
  let d11 = field[c11 * 2u + 0u]; let n11 = field[c11 * 2u + 1u];

  let d0 = mix(d00, d10, tx); let d1 = mix(d01, d11, tx);
  let n0 = mix(n00, n10, tx); let n1 = mix(n01, n11, tx);

  var out: FieldSample;
  out.disp = mix(d0, d1, tz);
  let blendedN = mix(n0, n1, tz);
  // Re-normalise after lerp.
  let nLenSq = dot(blendedN.xyz, blendedN.xyz);
  let safe = select(vec3f(0.0, 1.0, 0.0), blendedN.xyz * inverseSqrt(max(nLenSq, 1e-8)), nLenSq > 1e-6);
  out.normal = vec4f(safe, blendedN.w);
  return out;
}

@vertex fn vsMain(@location(0) uv: vec2f) -> VsOut {
  let s = sampleField(uv);
  // Rest XZ on the grid + horizontal displacement (currently 0; reserved
  // for choppy / FFT phase 2B).
  let restX = uv.x * water.tileSize - water.halfTile;
  let restZ = uv.y * water.tileSize - water.halfTile;
  let worldPos = vec3f(restX + s.disp.x, water.baseHeight + s.disp.y, restZ + s.disp.z);

  // Mirror of the engine's view + projection construction
  // (SCENE_SHADER, vsMain in WebGpuPostGraph.ts) so water aligns pixel-for-
  // pixel with the rest of the scene. RH camera, +Y up, forward = -Z view.
  let r = frame.cameraRight;
  let u = frame.cameraUp;
  let f = frame.cameraForward;
  let e = frame.cameraPosition;
  let toCam = worldPos - e;
  let viewX =  dot(toCam, r);
  let viewY =  dot(toCam, u);
  let viewZ = -dot(toCam, f);

  let near = frame.cameraNear; let far = frame.cameraFar;
  let fv = 1.0 / tan(frame.cameraFovY * 0.5);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let rInv = 1.0 / (near - far);
  let clipX = viewX * fv / aspect;
  let clipY = viewY * fv;
  let clipZ = viewZ * far * rInv + far * near * rInv;
  let clipW = -viewZ;

  var out: VsOut;
  out.clipPos = vec4f(clipX, clipY, clipZ, clipW);
  out.worldPos = worldPos;
  out.worldNormal = s.normal.xyz;
  out.viewZ = -viewZ; // positive for points in front of camera
  return out;
}

// Procedural sky reflection — abridged version of the renderer's
// sampleEnvironment(). Skips clouds/ground for a slightly cheaper sample
// and so reflections don't pull in noise that biases the Fresnel mix.
fn skyReflection(rayDir: vec3f, keyDir: vec3f) -> vec3f {
  let horizon = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  var sky = mix(frame.skyColorBelowHorizon, frame.skyColorAboveHorizon, horizon);
  // Fold in a soft sun disk so reflections of the sun are visible on calm
  // water. Matches the same exponent the engine uses.
  let sunExponent = 220.0 / max(0.05, frame.keyLightSourceSize);
  let sunCos = max(dot(rayDir, keyDir), 0.0);
  let softDisk = pow(sunCos, sunExponent);
  sky = sky + frame.keyLightColor * softDisk * 0.6;
  return sky;
}

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let N = normalize(in.worldNormal);
  let V = normalize(frame.cameraPosition - in.worldPos);
  let cosTheta = clamp(dot(N, V), 0.0, 1.0);

  // Schlick Fresnel
  let F0 = water.fresnelF0;
  let fresnel = F0 + (1.0 - F0) * pow(1.0 - cosTheta, 5.0);

  // Screen-space refraction. clipPos in the fragment shader is already in
  // framebuffer-pixel coordinates (top-left origin) so it doubles as the
  // sample target; the refraction offset is added in the same space and
  // converted to UV by dividing by the texture dimensions.
  let dimsU = textureDimensions(sceneCopy);
  let dimW = f32(dimsU.x);
  let dimH = f32(dimsU.y);
  let baseUv = vec2f(in.clipPos.x / dimW, in.clipPos.y / dimH);
  let pixelOffset = N.xz * (water.refractionStrength / max(0.5, in.viewZ));
  let refractUv = clamp(
    baseUv + vec2f(pixelOffset.x / dimW, pixelOffset.y / dimH),
    vec2f(0.0),
    vec2f(1.0),
  );
  let sceneColor = textureSampleLevel(sceneCopy, sceneSampler, refractUv, 0.0).rgb;

  // Depth-tinted refraction: deeper view (more grazing) pulls toward the
  // deep colour; near-vertical view shows the shallow tint.
  let waterTint = mix(water.shallowColor, water.deepColor, 1.0 - cosTheta);
  let refracted = sceneColor * waterTint;

  // Sky reflection sample at the mirrored ray.
  let R = reflect(-V, N);
  let sky = skyReflection(R, frame.keyLightDir) * water.reflectionTint;

  var color = mix(refracted, sky, fresnel * water.reflectionStrength);

  // Direct sun specular (Blinn-Phong-ish; matches the blog's tight high
  // exponent for a sharp sun glint on the water).
  let H = normalize(V + frame.keyLightDir);
  let specDot = max(0.0, dot(N, H));
  let spec = pow(specDot, water.specularExponent) * water.specularIntensity;
  color = color + frame.keyLightColor * spec;

  // Distance fog — match the engine's exponential fog so the horizon doesn't
  // pop where water ends.
  if (frame.fogEnabled > 0.5) {
    let dist = length(in.worldPos - frame.cameraPosition);
    let fogStart = frame.fogStartDistance;
    let fogEnd = max(fogStart + 0.001, frame.fogEndDistance);
    let linearFog = clamp((dist - fogStart) / (fogEnd - fogStart), 0.0, 1.0);
    let exponentialFog = 1.0 - exp(-frame.fogDensity * dist);
    let fogAmount = clamp(max(linearFog, exponentialFog), 0.0, 1.0);
    color = mix(color, frame.fogColor, fogAmount);
  }

  return vec4f(color, 1.0);
}
`;

// ── Geometry build ────────────────────────────────────────────────────────

// Builds the flat plane vertex/index buffers. Per-vertex attribute is just
// the cell UV in [0,1]² (2 floats); world XZ is reconstructed in the vertex
// shader from `tileSize`. This keeps the buffer small (~520 KB at 256 res)
// and means the buffer never has to be touched again after upload.
const buildPlaneUVs = (gridResolution: number): Float32Array => {
  const verts = gridResolution + 1;
  const out = new Float32Array(verts * verts * 2);
  for (let j = 0; j < verts; j += 1) {
    for (let i = 0; i < verts; i += 1) {
      const idx = (j * verts + i) * 2;
      out[idx + 0] = i / gridResolution;
      out[idx + 1] = j / gridResolution;
    }
  }
  return out;
};

const buildPlaneIndices = (gridResolution: number): Uint32Array => {
  const verts = gridResolution + 1;
  const quadCount = gridResolution * gridResolution;
  const out = new Uint32Array(quadCount * 6);
  let cursor = 0;
  for (let j = 0; j < gridResolution; j += 1) {
    for (let i = 0; i < gridResolution; i += 1) {
      const a = j * verts + i;
      const b = a + 1;
      const c = a + verts;
      const d = c + 1;
      // Two CCW triangles when viewed from +Y (water surface facing up).
      out[cursor + 0] = a;
      out[cursor + 1] = c;
      out[cursor + 2] = b;
      out[cursor + 3] = b;
      out[cursor + 4] = c;
      out[cursor + 5] = d;
      cursor += 6;
    }
  }
  return out;
};

// ── Public class ──────────────────────────────────────────────────────────

type GpuResources = {
  device: GPUDevice;
  // Compute pipeline + bindings
  computePipeline: GPUComputePipeline;
  computeBindGroup: GPUBindGroup;
  // Render pipeline + bindings (sceneCopy view replaced on resize → bind
  // group is rebuilt; everything else is stable).
  renderPipeline: GPURenderPipeline;
  renderBindGroupLayout: GPUBindGroupLayout;
  renderBindGroup: GPUBindGroup | null;
  cachedSceneTextureSize: { width: number; height: number; format: GPUTextureFormat } | null;
  // Buffers
  waveBuffer: GPUBuffer;        // storage, MAX_WAVES × 2 vec4f
  fieldBuffer: GPUBuffer;       // storage, gridRes² × 2 vec4f
  tideUniformBuffer: GPUBuffer; // 8 floats
  waterUniformBuffer: GPUBuffer; // WATER_UNIFORM_FLOAT_COUNT
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  sampler: GPUSampler;
  // Owned scene-color copy texture
  sceneCopy: { texture: GPUTexture; view: GPUTextureView } | null;
  // Cached scene-frame-uniforms reference so the render bind group can be
  // built lazily when the renderer first publishes it.
  cachedFrameBuffer: GPUBuffer | null;
};

export class Ocean {
  /** Stages the user must add to `engineOptions.webGpuStages`. */
  readonly stages: WebGpuStage[];

  // Persisted parameters (so partial setOptions() works).
  private size: number;
  private gridResolution: number;
  private heightY: number;
  private windDirectionDegrees: number;
  private windSpeed: number;
  private amplitude: number;
  private waveCount: number;
  private wavelengthMax: number;
  private wavelengthMin: number;
  private directionalSpreadDegrees: number;
  private seed: number;
  private material: WaterMaterial;

  private waves: WaveComponent[];
  private waveDataDirty = true;
  private waterUniformsDirty = true;

  private gpu: GpuResources | null = null;
  private disposed = false;

  constructor(options: OceanOptions) {
    this.size = options.size;
    this.gridResolution = Math.max(2, Math.floor(options.gridResolution ?? 256));
    this.heightY = options.height ?? 0;
    this.windDirectionDegrees = options.windDirectionDegrees ?? 0;
    this.windSpeed = options.windSpeed ?? 8;
    this.amplitude = options.amplitude ?? 0.4;
    this.waveCount = Math.min(MAX_WAVES, Math.max(1, Math.floor(options.waveCount ?? 12)));
    this.wavelengthMax = options.wavelengthMax ?? this.size * 0.5;
    this.wavelengthMin = options.wavelengthMin ?? this.size / 12;
    this.directionalSpreadDegrees = options.directionalSpreadDegrees ?? 35;
    this.seed = options.seed ?? 1;
    this.material = options.material ?? createDefaultWaterMaterial();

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

    this.stages = [
      this.makeComputeStage(),
      this.makeRenderStage(),
    ];
  }

  /** Mutate one or more spectrum / placement options. Cheap. */
  setOptions(
    next: Partial<
      Omit<OceanOptions, 'size' | 'gridResolution' | 'material' | 'seed'>
    > & { material?: Partial<WaterMaterial> },
  ): void {
    if (next.height !== undefined) this.heightY = next.height;

    let spectrumDirty = false;
    if (next.windDirectionDegrees !== undefined) { this.windDirectionDegrees = next.windDirectionDegrees; spectrumDirty = true; }
    if (next.windSpeed !== undefined) { this.windSpeed = next.windSpeed; spectrumDirty = true; }
    if (next.amplitude !== undefined) { this.amplitude = next.amplitude; spectrumDirty = true; }
    if (next.waveCount !== undefined) { this.waveCount = Math.min(MAX_WAVES, Math.max(1, Math.floor(next.waveCount))); spectrumDirty = true; }
    if (next.wavelengthMax !== undefined) { this.wavelengthMax = next.wavelengthMax; spectrumDirty = true; }
    if (next.wavelengthMin !== undefined) { this.wavelengthMin = next.wavelengthMin; spectrumDirty = true; }
    if (next.directionalSpreadDegrees !== undefined) { this.directionalSpreadDegrees = next.directionalSpreadDegrees; spectrumDirty = true; }

    if (spectrumDirty) {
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
      this.waveDataDirty = true;
    }

    if (next.material) {
      this.material = { ...this.material, ...next.material };
    }
    this.waterUniformsDirty = true;
  }

  dispose(): void {
    this.disposed = true;
    if (!this.gpu) return;
    this.gpu.waveBuffer.destroy();
    this.gpu.fieldBuffer.destroy();
    this.gpu.tideUniformBuffer.destroy();
    this.gpu.waterUniformBuffer.destroy();
    this.gpu.vertexBuffer.destroy();
    this.gpu.indexBuffer.destroy();
    this.gpu.sceneCopy?.texture.destroy();
    this.gpu = null;
  }

  // ── Stage factories ─────────────────────────────────────────────────────

  private makeComputeStage(): WebGpuStage {
    return {
      name: 'ocean-displacement',
      injectionPoint: 'pre-scene',
      execute: (ctx) => {
        if (this.disposed) return;
        this.ensureGpu(ctx.device);
        if (!this.gpu) return;

        if (this.waveDataDirty) {
          this.uploadWaveData();
          this.waveDataDirty = false;
        }

        // Tide uniforms (time + scalars). Updated every frame.
        const tide = new Float32Array(TIDE_UNIFORM_FLOAT_COUNT);
        tide[0] = ctx.timeSeconds;
        tide[1] = this.waveCount;
        tide[2] = this.gridResolution + 1; // resolution = vertex count per axis
        tide[3] = this.size;
        ctx.device.queue.writeBuffer(this.gpu.tideUniformBuffer, 0, tide);

        const pass = ctx.encoder.beginComputePass({ label: 'ocean-displacement' });
        pass.setPipeline(this.gpu.computePipeline);
        pass.setBindGroup(0, this.gpu.computeBindGroup);
        const verts = this.gridResolution + 1;
        const groups = Math.ceil(verts / WORKGROUP_SIZE);
        pass.dispatchWorkgroups(groups, groups);
        pass.end();
      },
    };
  }

  private makeRenderStage(): WebGpuStage {
    return {
      name: 'ocean-shading',
      injectionPoint: 'pre-post',
      reads: [
        { name: 'scene-hdr', kind: 'texture-handle', required: true },
        { name: 'scene-depth', kind: 'texture-handle', required: true },
        { name: 'scene-frame-uniforms', kind: 'buffer', required: true },
      ],
      execute: (ctx) => {
        if (this.disposed) return;
        this.ensureGpu(ctx.device);
        if (!this.gpu) return;

        if (this.waterUniformsDirty) {
          this.uploadWaterUniforms();
          this.waterUniformsDirty = false;
        }

        const sceneHdr = ctx.resources.get<{ texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat }>('scene-hdr');
        const sceneDepth = ctx.resources.get<{ texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat }>('scene-depth');
        const frameBuffer = ctx.resources.get<GPUBuffer>('scene-frame-uniforms');
        if (!sceneHdr || !sceneDepth || !frameBuffer) return;

        // Lazily (re)allocate the scene-copy texture to match scene-hdr.
        this.ensureSceneCopy(ctx.device, sceneHdr);
        if (!this.gpu.sceneCopy) return;

        // Copy scene-hdr → sceneCopy so the fragment shader can sample the
        // colour behind the water without violating the WebGPU rule that
        // forbids reading from an attachment in the same pass.
        ctx.encoder.copyTextureToTexture(
          { texture: sceneHdr.texture },
          { texture: this.gpu.sceneCopy.texture },
          { width: sceneHdr.texture.width, height: sceneHdr.texture.height, depthOrArrayLayers: 1 },
        );

        // (Re)build the render bind group if the scene-copy view or the
        // scene-frame-uniforms buffer reference changed.
        if (
          this.gpu.renderBindGroup === null
          || this.gpu.cachedFrameBuffer !== frameBuffer
        ) {
          this.gpu.renderBindGroup = ctx.device.createBindGroup({
            label: 'ocean-render-bg',
            layout: this.gpu.renderBindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: frameBuffer } },
              { binding: 1, resource: { buffer: this.gpu.waterUniformBuffer } },
              { binding: 2, resource: { buffer: this.gpu.fieldBuffer } },
              { binding: 3, resource: this.gpu.sceneCopy.view },
              { binding: 4, resource: this.gpu.sampler },
            ],
          });
          this.gpu.cachedFrameBuffer = frameBuffer;
        }

        const pass = ctx.encoder.beginRenderPass({
          label: 'ocean-shading',
          colorAttachments: [
            {
              view: sceneHdr.view,
              loadOp: 'load',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: sceneDepth.view,
            // When `depthReadOnly` is true WebGPU forbids specifying load/store
            // ops for the depth aspect; omitting them keeps scene-depth intact
            // for downstream stages while letting water depth-test against the
            // already-rendered terrain.
            depthReadOnly: true,
          },
        });
        pass.setPipeline(this.gpu.renderPipeline);
        pass.setBindGroup(0, this.gpu.renderBindGroup);
        pass.setVertexBuffer(0, this.gpu.vertexBuffer);
        pass.setIndexBuffer(this.gpu.indexBuffer, 'uint32');
        pass.drawIndexed(this.gpu.indexCount);
        pass.end();
      },
    };
  }

  // ── GPU init ────────────────────────────────────────────────────────────

  private ensureGpu(device: GPUDevice): void {
    if (this.gpu) return;
    if (this.disposed) return;

    const verts = this.gridResolution + 1;
    const fieldCells = verts * verts;

    const waveBuffer = device.createBuffer({
      label: 'ocean-waves',
      size: MAX_WAVES * WAVE_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const fieldBuffer = device.createBuffer({
      label: 'ocean-field',
      size: fieldCells * FIELD_FLOATS_PER_CELL * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const tideUniformBuffer = device.createBuffer({
      label: 'ocean-tide-uniform',
      size: TIDE_UNIFORM_FLOAT_COUNT * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const waterUniformBuffer = device.createBuffer({
      label: 'ocean-water-uniform',
      size: WATER_UNIFORM_FLOAT_COUNT * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const planeUVs = buildPlaneUVs(this.gridResolution);
    const planeIndices = buildPlaneIndices(this.gridResolution);
    const vertexBuffer = device.createBuffer({
      label: 'ocean-vertices',
      size: planeUVs.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vertexBuffer, 0, planeUVs);
    const indexBuffer = device.createBuffer({
      label: 'ocean-indices',
      size: planeIndices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(indexBuffer, 0, planeIndices);

    // ── Compute pipeline ──
    const computeLayout = device.createBindGroupLayout({
      label: 'ocean-compute-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const computeModule = device.createShaderModule({ label: 'ocean-compute', code: OCEAN_COMPUTE_SHADER });
    const computePipeline = device.createComputePipeline({
      label: 'ocean-compute-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [computeLayout] }),
      compute: { module: computeModule, entryPoint: 'csMain' },
    });
    const computeBindGroup = device.createBindGroup({
      label: 'ocean-compute-bg',
      layout: computeLayout,
      entries: [
        { binding: 0, resource: { buffer: waveBuffer } },
        { binding: 1, resource: { buffer: fieldBuffer } },
        { binding: 2, resource: { buffer: tideUniformBuffer } },
      ],
    });

    // ── Render pipeline ──
    const renderBindGroupLayout = device.createBindGroupLayout({
      label: 'ocean-render-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const renderModule = device.createShaderModule({ label: 'ocean-render', code: OCEAN_RENDER_SHADER });
    // The scene HDR format isn't known until the first frame, but in the
    // current renderer it's always rgba16float. Hard-coding it matches the
    // engine's hdr resource creation; if that ever changes we'd rebuild the
    // pipeline lazily on format mismatch.
    const renderPipeline = device.createRenderPipeline({
      label: 'ocean-render-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [renderBindGroupLayout] }),
      vertex: {
        module: renderModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: 8,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
          },
        ],
      },
      fragment: {
        module: renderModule,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: 'depth24plus',
        depthCompare: 'less',
        depthWriteEnabled: false,
      },
    });

    const sampler = device.createSampler({
      label: 'ocean-scene-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.gpu = {
      device,
      computePipeline,
      computeBindGroup,
      renderPipeline,
      renderBindGroupLayout,
      renderBindGroup: null,
      cachedSceneTextureSize: null,
      waveBuffer,
      fieldBuffer,
      tideUniformBuffer,
      waterUniformBuffer,
      vertexBuffer,
      indexBuffer,
      indexCount: planeIndices.length,
      sampler,
      sceneCopy: null,
      cachedFrameBuffer: null,
    };
  }

  private uploadWaveData(): void {
    if (!this.gpu) return;
    const data = new Float32Array(MAX_WAVES * WAVE_STRIDE_FLOATS);
    for (let i = 0; i < this.waves.length; i += 1) {
      const w = this.waves[i];
      const base = i * WAVE_STRIDE_FLOATS;
      data[base + 0] = w.kx;
      data[base + 1] = w.kz;
      data[base + 2] = w.omega;
      data[base + 3] = w.amplitude;
      data[base + 4] = w.phase;
    }
    this.gpu.device.queue.writeBuffer(this.gpu.waveBuffer, 0, data);
  }

  private uploadWaterUniforms(): void {
    if (!this.gpu) return;
    const verts = this.gridResolution + 1;
    const u = new Float32Array(WATER_UNIFORM_FLOAT_COUNT);
    // tile placement
    u[0] = this.size;            // tileSize
    u[1] = this.size * 0.5;      // halfTile
    u[2] = this.heightY;         // baseHeight
    u[3] = verts;                // gridRes (vertex count per axis)
    // material — order matches WaterUniforms struct in OCEAN_RENDER_SHADER
    const m = this.material;
    u[4] = m.deepColor[0]; u[5] = m.deepColor[1]; u[6] = m.deepColor[2];
    u[7] = m.fresnelF0;
    u[8] = m.shallowColor[0]; u[9] = m.shallowColor[1]; u[10] = m.shallowColor[2];
    u[11] = m.reflectionStrength;
    u[12] = m.reflectionTint[0]; u[13] = m.reflectionTint[1]; u[14] = m.reflectionTint[2];
    u[15] = m.refractionStrength;
    u[16] = m.specularExponent;
    u[17] = m.specularIntensity;
    // u[18..23] padding
    this.gpu.device.queue.writeBuffer(this.gpu.waterUniformBuffer, 0, u);
  }

  private ensureSceneCopy(
    device: GPUDevice,
    sceneHdr: { texture: GPUTexture; format: GPUTextureFormat },
  ): void {
    if (!this.gpu) return;
    const w = sceneHdr.texture.width;
    const h = sceneHdr.texture.height;
    const cached = this.gpu.cachedSceneTextureSize;
    if (
      this.gpu.sceneCopy
      && cached
      && cached.width === w
      && cached.height === h
      && cached.format === sceneHdr.format
    ) {
      return;
    }
    this.gpu.sceneCopy?.texture.destroy();
    const texture = device.createTexture({
      label: 'ocean-scene-copy',
      size: { width: w, height: h, depthOrArrayLayers: 1 },
      format: sceneHdr.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.gpu.sceneCopy = { texture, view: texture.createView() };
    this.gpu.cachedSceneTextureSize = { width: w, height: h, format: sceneHdr.format };
    // Force render bind group rebuild on next frame.
    this.gpu.renderBindGroup = null;
  }
}
