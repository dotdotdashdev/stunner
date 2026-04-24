// FluidSurface: a GPU-driven animated fluid surface with realistic shading.
//
// Phase 3 architecture (cascade FFT, choppy displacement, depth-edge foam, SSS):
//
//   1. **K cascaded Tessendorf IFFTs**, one per spatial scale. Each
//      cascade owns its own Phillips spectrum (`h0`, `h0(-k)*`), time-
//      stepped spectrum (`ht`), ping-pong scratch buffer, and final
//      spatial-domain field. Defaults: 3 cascades — swell (largest tile),
//      chop (mid), ripples (smallest). Each cascade tiles N times across
//      the visible mesh; their physical sizes are coprime-ish so the
//      visible repeat period of the sum is much longer than any single
//      cascade.
//
//   2. **Choppy displacement** uses Tessendorf's exact horizontal
//      displacement spectrum D(k) = -i·(k/|k|)·h(k), evaluated by two
//      additional IFFTs per cascade (Dx, Dz). This produces sharper
//      crests and wider, flatter troughs than a gradient approximation,
//      because the spectrum-domain |k|^-1 weighting emphasises long
//      wavelengths and the per-vertex displacement squeezes mesh
//      vertices toward crest peaks rather than just sliding them along
//      the local slope.
//
//   3. **Render stage** binds K cascade fields, plus `scene-hdr` (for
//      refraction sampling), `scene-depth` (for depth-edge foam), and
//      `scene-frame-uniforms`. The vertex shader sums displacement and
//      gradient contributions across all K cascades; the fragment shader
//      builds the final normal from the summed gradient and combines:
//        - Schlick Fresnel-mixed sky reflection + scene-color refraction
//        - Direct-sun specular (Blinn-Phong)
//        - SSS wrap-light tint, modulated by upward wave displacement
//        - Depth-edge foam: thin-fluid mask from sceneDepth comparison
//        - Engine fog blend
//
// Each cascade runs the same Stockham radix-2 IFFT three times — once
// for height, once for Dx, once for Dz — sharing one butterfly pipeline.
// At N=256 that's 3×16 = 48 IFFT dispatches per cascade, ~150 per frame
// for 3 cascades plus time-step + pack passes. Spectrum bake only
// re-runs on wind change.
//
// `gridResolution` (N) must be a power of two and is shared across
// cascades. The mesh has `(N + 1)²` vertices.
//
// Public surface:
//
//   const fluid = new FluidSurface({
//     size: 160,
//     cascades: [
//       { tileRepeats: 4,  weight: 1.0  }, // swell — 40m physical
//       { tileRepeats: 20, weight: 0.5  }, // chop  —  8m physical
//       { tileRepeats: 80, weight: 0.25 }, // ripples — 2m physical
//     ],
//   });
//   engineOptions.webGpuStages = [...other, ...fluid.stages];
//   fluid.setOptions({ amplitude: 0.6, windSpeed: 12 });
//   fluid.dispose();
//
// FluidSurface does NOT participate in the standard scene-mesh draw path —
// `scene.meshes` should not contain anything from FluidSurface.

import type {
  WebGpuStage,
  WebGpuStageContext,
} from '../renderer/post/WebGpuPostGraph';
import { createDefaultFluidMaterial, type FluidMaterial } from './FluidTypes';

const WORKGROUP_SIZE = 8;
const FIELD_FLOATS_PER_CELL = 8; // 2 vec4 per cell (displacement + gradient).
const FLUID_UNIFORM_FLOAT_COUNT = 32;
const SPECTRUM_UNIFORM_FLOAT_COUNT = 8;
const TIME_UNIFORM_FLOAT_COUNT = 4;
const PACK_UNIFORM_FLOAT_COUNT = 8;
const BUTTERFLY_SLOT_BYTES = 256;
const BUTTERFLY_FLOATS_PER_SLOT = BUTTERFLY_SLOT_BYTES / 4;

/** Number of FFT cascades. Hardcoded to keep WGSL bind layouts stable. */
const CASCADE_COUNT = 3;

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;
const log2u = (n: number): number => Math.round(Math.log2(n));

export type FluidSurfaceCascade = {
  /**
   * How many times this cascade tiles across the visible mesh. Spectrum
   * domain size is `size / tileRepeats`. Pick coprime-ish ratios across
   * cascades so the combined repeat period is large.
   */
  tileRepeats: number;
  /**
   * Per-cascade amplitude weight. The displacement and gradient of this
   * cascade are multiplied by `weight` before summing into the final
   * field. Typical: 1.0 for swell, 0.5 for chop, 0.25 for ripples.
   */
  weight: number;
  /**
   * Per-cascade wind direction offset in degrees, added to the global
   * `windDirectionDegrees`. Splaying cascades by ±20–60° decorrelates
   * the swell, chop, and ripple bands so wave crests cross instead of
   * marching in lock-step — the visual difference between a single
   * directional spectrum and a true fluid. Defaults to 0.
   */
  windDirectionOffsetDegrees?: number;
};

const DEFAULT_CASCADES: readonly FluidSurfaceCascade[] = [
  { tileRepeats: 4,  weight: 1.0,  windDirectionOffsetDegrees: 0  },
  { tileRepeats: 20, weight: 0.5,  windDirectionOffsetDegrees: 30 },
  { tileRepeats: 80, weight: 0.25, windDirectionOffsetDegrees: -45 },
];

export type FluidSurfaceOptions = {
  /** Tile size in world units (XZ). The plane is centred at the origin. */
  size: number;
  /**
   * Vertex/sample resolution along each axis. Must be a power of two.
   * Vertex count is `(gridResolution + 1)²`. 256 ≈ 65k verts.
   */
  gridResolution?: number;
  /** Calm-fluid Y in world units. Vertex displacement is added on top. */
  height?: number;
  /** Wind direction in degrees. 0 = +X, 90 = +Z. */
  windDirectionDegrees?: number;
  /** Wind speed in m/s. Drives the Phillips spectrum scale. */
  windSpeed?: number;
  /** Master amplitude multiplier (post-FFT linear gain). */
  amplitude?: number;
  /**
   * Cascade configuration. Defaults to 3 cascades with tile repeats
   * `[4, 20, 80]` and weights `[1, 0.5, 0.25]`. Must contain exactly 3
   * entries (CASCADE_COUNT).
   */
  cascades?: FluidSurfaceCascade[];
  /** Optional fluid material; defaults to `createDefaultFluidMaterial()`. */
  material?: FluidMaterial;
  /** Deterministic seed for the hashed Gaussian noise driving h0(k). */
  seed?: number;
};

// ── WGSL ──────────────────────────────────────────────────────────────────

// Helpers shared by every compute kernel below. WGSL has no #include so we
// concatenate at JS template-string level. Avoid backticks inside any of
// these strings — the host string IS a template literal.
const COMMON_WGSL = /* wgsl */ `
const TWO_PI: f32 = 6.28318530717958647692;

fn complex_mul(a: vec2f, b: vec2f) -> vec2f {
  return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

fn complex_exp(theta: f32) -> vec2f {
  return vec2f(cos(theta), sin(theta));
}

fn hash22(p: vec2u) -> vec2f {
  var v: vec2u = p * vec2u(73856093u, 19349663u);
  v = (v ^ (v >> vec2u(16u))) * vec2u(2654435769u);
  v = v ^ (v >> vec2u(16u));
  return vec2f(v) / 4294967296.0;
}

fn gaussian2(p: vec2u, salt: u32) -> vec2f {
  let u = hash22(p + vec2u(salt));
  let u1 = max(u.x, 1e-7);
  let mag = sqrt(-2.0 * log(u1));
  let ang = TWO_PI * u.y;
  return vec2f(mag * cos(ang), mag * sin(ang));
}

fn k_for(n: u32, N: u32, L: f32) -> f32 {
  let half = N / 2u;
  let signed_n = select(i32(n) - i32(N), i32(n), n < half);
  return TWO_PI * f32(signed_n) / L;
}
`;

const OCEAN_SPECTRUM_BAKE_SHADER = /* wgsl */ `
${COMMON_WGSL}

struct SpectrumParams {
  size: f32,
  windDirX: f32,
  windDirZ: f32,
  windSpeed: f32,
  amplitude: f32,
  fftSize: f32,
  seed: f32,
  smallWaveCutoff: f32,
};

@group(0) @binding(0) var<storage, read_write> h0: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> h0Neg: array<vec2f>;
@group(0) @binding(2) var<uniform> params: SpectrumParams;

fn phillips(k: vec2f, windDir: vec2f, windSpeed: f32, A: f32, smallCutoff: f32) -> f32 {
  let kLen = length(k);
  if (kLen < 1e-6) { return 0.0; }
  let kHat = k / kLen;
  let L = max(0.0001, windSpeed * windSpeed / 9.81);
  let kL = kLen * L;
  let kdotw = dot(kHat, windDir);
  let p = A * exp(-1.0 / (kL * kL)) / pow(kLen, 4.0) * (kdotw * kdotw);
  let damping = exp(-(kLen * kLen) * (smallCutoff * smallCutoff));
  return p * damping;
}

@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3u) {
  let N = u32(params.fftSize);
  if (gid.x >= N || gid.y >= N) { return; }
  let idx = gid.y * N + gid.x;

  let kx = k_for(gid.x, N, params.size);
  let kz = k_for(gid.y, N, params.size);
  let k = vec2f(kx, kz);

  let nIdxX = (N - gid.x) % N;
  let nIdxZ = (N - gid.y) % N;
  let nKx = k_for(nIdxX, N, params.size);
  let nKz = k_for(nIdxZ, N, params.size);
  let nK = vec2f(nKx, nKz);

  let windLen = max(1e-6, length(vec2f(params.windDirX, params.windDirZ)));
  let windDir = vec2f(params.windDirX, params.windDirZ) / windLen;

  let pK = phillips(k, windDir, params.windSpeed, params.amplitude, params.smallWaveCutoff);
  let pNK = phillips(nK, windDir, params.windSpeed, params.amplitude, params.smallWaveCutoff);

  // Per-cascade RNG salt prevents identical noise across cascades, which
  // would otherwise produce sympathetic patterns at common frequencies.
  let seedU = bitcast<u32>(params.seed) ^ 0x9E3779B9u;
  let r1 = gaussian2(gid.xy, seedU);
  let r2 = gaussian2(gid.xy, seedU ^ 0x85EBCA6Bu);

  let h0K = r1 * sqrt(pK * 0.5);
  let h0NK = r2 * sqrt(pNK * 0.5);

  h0[idx] = h0K;
  h0Neg[idx] = vec2f(h0NK.x, -h0NK.y);
}
`;

const OCEAN_TIME_STEP_SHADER = /* wgsl */ `
${COMMON_WGSL}

struct TimeParams {
  fftSize: f32,
  size: f32,
  time: f32,
  _pad: f32,
};

@group(0) @binding(0) var<storage, read> h0: array<vec2f>;
@group(0) @binding(1) var<storage, read> h0Neg: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> ht: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> dxSpec: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> dzSpec: array<vec2f>;
@group(0) @binding(5) var<uniform> params: TimeParams;

@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3u) {
  let N = u32(params.fftSize);
  if (gid.x >= N || gid.y >= N) { return; }
  let idx = gid.y * N + gid.x;

  let kx = k_for(gid.x, N, params.size);
  let kz = k_for(gid.y, N, params.size);
  let kLen = length(vec2f(kx, kz));
  let omega = sqrt(9.81 * max(kLen, 1e-6));
  let theta = omega * params.time;
  let expPos = complex_exp( theta);
  let expNeg = complex_exp(-theta);

  let h0_k = h0[idx];
  let h0_nk = h0Neg[idx];
  let h = complex_mul(h0_k, expPos) + complex_mul(h0_nk, expNeg);
  ht[idx] = h;

  // Tessendorf horizontal displacement spectrum: D(k) = -i*(k/|k|)*h(k).
  // For complex h = (re, im), -i*h = (im, -re). Multiplied by the real
  // scalar component (kx/|k| or kz/|k|) gives the per-axis displacement
  // spectrum. At k=0 we set the displacement to zero (constant drift).
  let invK = select(0.0, 1.0 / kLen, kLen > 1e-6);
  let neg_i_h = vec2f(h.y, -h.x);
  dxSpec[idx] = neg_i_h * (kx * invK);
  dzSpec[idx] = neg_i_h * (kz * invK);
}
`;

// Stockham radix-2 butterfly — same shader for all cascades.
const OCEAN_BUTTERFLY_SHADER = /* wgsl */ `
${COMMON_WGSL}

struct ButterflyParams {
  fftSize: f32,
  passIndex: f32,
  direction: f32,
  inverseSign: f32,
};

@group(0) @binding(0) var<storage, read> src: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> dst: array<vec2f>;
@group(0) @binding(2) var<uniform> params: ButterflyParams;

@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3u) {
  let N = u32(params.fftSize);
  if (gid.x >= N || gid.y >= N) { return; }

  let p = u32(params.passIndex);
  let m = 1u << (p + 1u);
  let mh = m >> 1u;

  let dir = u32(params.direction);
  var jFft: u32;
  var rowIdx: u32;
  if (dir == 0u) { jFft = gid.x; rowIdx = gid.y; }
  else           { jFft = gid.y; rowIdx = gid.x; }

  let q = jFft % m;
  let pStart = jFft - q;
  let kInBfly = q % mh;

  let aFftIdx = (pStart >> 1u) + kInBfly;
  let bFftIdx = aFftIdx + N / 2u;

  var aIdx: u32;
  var bIdx: u32;
  if (dir == 0u) {
    aIdx = rowIdx * N + aFftIdx;
    bIdx = rowIdx * N + bFftIdx;
  } else {
    aIdx = aFftIdx * N + rowIdx;
    bIdx = bFftIdx * N + rowIdx;
  }

  let theta = params.inverseSign * TWO_PI * f32(kInBfly) / f32(m);
  let w = vec2f(cos(theta), sin(theta));

  let av = src[aIdx];
  let bv = src[bIdx];
  let twisted = complex_mul(w, bv);

  var result: vec2f;
  if (q < mh) { result = av + twisted; }
  else        { result = av - twisted; }

  let dstIdx = gid.y * N + gid.x;
  dst[dstIdx] = result;
}
`;

// ── Pack pass ─────────────────────────────────────────────────────────────
//
// Reads the three cascade IFFT outputs (h, Dx, Dz), normalises by 1/N²,
// applies the per-cascade weight + global amplitude, derives the height
// gradient via finite differences for normal generation, and writes the
// conventional field layout consumed by the render shader.
//
// Field layout per cell:
//   field[idx*2 + 0] = vec4f(dispX, dispY, dispZ, _)
//   field[idx*2 + 1] = vec4f(dHdX, dHdZ, _, _)

const OCEAN_PACK_SHADER = /* wgsl */ `
${COMMON_WGSL}

struct PackParams {
  fftSize: f32,
  meshVertCount: f32,
  invN2: f32,
  cellSize: f32,
  amplitudeScale: f32,
  choppyScale: f32,
  _pad0: f32,
  _pad1: f32,
};

@group(0) @binding(0) var<storage, read> heightBuf: array<vec2f>;
@group(0) @binding(1) var<storage, read> dxBuf: array<vec2f>;
@group(0) @binding(2) var<storage, read> dzBuf: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> field: array<vec4f>;
@group(0) @binding(4) var<uniform> params: PackParams;

fn heightAt(cx: u32, cz: u32, N: u32) -> f32 {
  return heightBuf[cz * N + cx].x * params.invN2 * params.amplitudeScale;
}

@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3u) {
  let M = u32(params.meshVertCount);
  if (gid.x >= M || gid.y >= M) { return; }
  let N = u32(params.fftSize);

  let cx = gid.x % N;
  let cz = gid.y % N;
  let cxP = (cx + 1u) % N;
  let cxM = (cx + N - 1u) % N;
  let czP = (cz + 1u) % N;
  let czM = (cz + N - 1u) % N;

  let h = heightAt(cx, cz, N);
  let hxp = heightAt(cxP, cz, N);
  let hxm = heightAt(cxM, cz, N);
  let hzp = heightAt(cx, czP, N);
  let hzm = heightAt(cx, czM, N);

  let dHdX = (hxp - hxm) * 0.5 / params.cellSize;
  let dHdZ = (hzp - hzm) * 0.5 / params.cellSize;

  // Real Tessendorf horizontal displacement (already in spatial domain
  // post-IFFT). Negative sign matches Tessendorf's paper convention so
  // vertices are pulled toward crests.
  let cellLin = cz * N + cx;
  let dispX = -dxBuf[cellLin].x * params.invN2 * params.amplitudeScale * params.choppyScale;
  let dispZ = -dzBuf[cellLin].x * params.invN2 * params.amplitudeScale * params.choppyScale;

  let cellIndex = (gid.y * M + gid.x);
  field[cellIndex * 2u + 0u] = vec4f(dispX, h, dispZ, 0.0);
  field[cellIndex * 2u + 1u] = vec4f(dHdX, dHdZ, 0.0, 0.0);
}
`;

// ── Render shader ─────────────────────────────────────────────────────────
//
// Vertex shader sums displacement + gradient across all CASCADE_COUNT
// cascades, each tiled by its own `cascadeRepeats[i]` factor. Fragment
// shader builds the final normal from the summed gradient and applies
// Fresnel + scene-color refraction + procedural sky reflection + sun
// specular + SSS wrap-light + depth-edge foam + engine fog.

const OCEAN_RENDER_SHADER = /* wgsl */ `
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

struct FluidUniforms {
  // tile placement (4)
  tileSize: f32, halfTile: f32, baseHeight: f32, meshVertCount: f32,
  // material (16)
  deepColor: vec3f, fresnelF0: f32,
  shallowColor: vec3f, reflectionStrength: f32,
  reflectionTint: vec3f, refractionStrength: f32,
  specularExponent: f32, specularIntensity: f32, sssStrength: f32, foamStrength: f32,
  // cascade tile repeats + weights (8)
  cascadeRepeats: vec4f,
  cascadeWeights: vec4f,
  // foam + sss extras (4)
  foamThickness: f32, sssColorR: f32, sssColorG: f32, sssColorB: f32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fluid: FluidUniforms;
@group(0) @binding(2) var<storage, read> field0: array<vec4f>;
@group(0) @binding(3) var<storage, read> field1: array<vec4f>;
@group(0) @binding(4) var<storage, read> field2: array<vec4f>;
@group(0) @binding(5) var sceneCopy: texture_2d<f32>;
@group(0) @binding(6) var sceneDepthTex: texture_depth_2d;
@group(0) @binding(7) var sceneSampler: sampler;

struct VsOut {
  @builtin(position) clipPos: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) sumGradient: vec2f,  // (dHdX, dHdZ) summed across cascades
  @location(2) viewZ: f32,
  @location(3) waveHeight: f32,     // summed disp.y, for SSS modulation
};

struct FieldSample { dispX: f32, dispY: f32, dispZ: f32, dHdX: f32, dHdZ: f32 };

fn cellIndexWrap(ix: i32, iy: i32, M: i32) -> u32 {
  // Wrap mesh-resolution sample coords so the seam tiles seamlessly.
  let cx = ((ix % M) + M) % M;
  let cy = ((iy % M) + M) % M;
  return u32(cy * M + cx);
}

fn sampleCascade(buf: ptr<storage, array<vec4f>, read>, uv: vec2f, weight: f32) -> FieldSample {
  let M = i32(fluid.meshVertCount);
  let cellsF = max(1.0, fluid.meshVertCount - 1.0);
  let fx = uv.x * cellsF;
  let fz = uv.y * cellsF;
  let i0 = i32(floor(fx));
  let j0 = i32(floor(fz));
  let i1 = i0 + 1;
  let j1 = j0 + 1;
  let tx = fx - f32(i0);
  let tz = fz - f32(j0);

  let c00 = cellIndexWrap(i0, j0, M);
  let c10 = cellIndexWrap(i1, j0, M);
  let c01 = cellIndexWrap(i0, j1, M);
  let c11 = cellIndexWrap(i1, j1, M);

  let d00 = (*buf)[c00 * 2u + 0u]; let n00 = (*buf)[c00 * 2u + 1u];
  let d10 = (*buf)[c10 * 2u + 0u]; let n10 = (*buf)[c10 * 2u + 1u];
  let d01 = (*buf)[c01 * 2u + 0u]; let n01 = (*buf)[c01 * 2u + 1u];
  let d11 = (*buf)[c11 * 2u + 0u]; let n11 = (*buf)[c11 * 2u + 1u];

  let d0 = mix(d00, d10, tx); let d1 = mix(d01, d11, tx);
  let n0 = mix(n00, n10, tx); let n1 = mix(n01, n11, tx);
  let disp = mix(d0, d1, tz);
  let grad = mix(n0, n1, tz);

  var out: FieldSample;
  out.dispX = disp.x * weight;
  out.dispY = disp.y * weight;
  out.dispZ = disp.z * weight;
  out.dHdX = grad.x * weight;
  out.dHdZ = grad.y * weight;
  return out;
}

@vertex fn vsMain(@location(0) uv: vec2f) -> VsOut {
  // Sum across cascades. Each cascade tiles UV by its own repeat factor;
  // wrapping with fract() works because cascades are computed on a
  // periodic spectrum, so seams between tiles match perfectly.
  let s0 = sampleCascade(&field0, fract(uv * fluid.cascadeRepeats.x), fluid.cascadeWeights.x);
  let s1 = sampleCascade(&field1, fract(uv * fluid.cascadeRepeats.y), fluid.cascadeWeights.y);
  let s2 = sampleCascade(&field2, fract(uv * fluid.cascadeRepeats.z), fluid.cascadeWeights.z);

  let sumDispX = s0.dispX + s1.dispX + s2.dispX;
  let sumDispY = s0.dispY + s1.dispY + s2.dispY;
  let sumDispZ = s0.dispZ + s1.dispZ + s2.dispZ;
  let sumDhdX  = s0.dHdX  + s1.dHdX  + s2.dHdX;
  let sumDhdZ  = s0.dHdZ  + s1.dHdZ  + s2.dHdZ;

  let restX = uv.x * fluid.tileSize - fluid.halfTile;
  let restZ = uv.y * fluid.tileSize - fluid.halfTile;
  let worldPos = vec3f(restX + sumDispX, fluid.baseHeight + sumDispY, restZ + sumDispZ);

  // Mirror engine view+projection (SCENE_SHADER vsMain in WebGpuPostGraph).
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
  out.sumGradient = vec2f(sumDhdX, sumDhdZ);
  out.viewZ = -viewZ;
  out.waveHeight = sumDispY;
  return out;
}

fn skyReflection(rayDir: vec3f, keyDir: vec3f) -> vec3f {
  let horizon = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  var sky = mix(frame.skyColorBelowHorizon, frame.skyColorAboveHorizon, horizon);
  let sunExponent = 220.0 / max(0.05, frame.keyLightSourceSize);
  let sunCos = max(dot(rayDir, keyDir), 0.0);
  let softDisk = pow(sunCos, sunExponent);
  sky = sky + frame.keyLightColor * softDisk * 0.6;
  return sky;
}

// Linearize a depth24plus sample into view-space distance (positive in
// front of camera). Inverts the projection in vsMain:
//   d = far·(V − near) / ((far − near)·V)   where V = -viewZ > 0
// Solved for V:
//   V = far·near / (far − d·(far − near))
fn linearizeDepth(d: f32) -> f32 {
  let near = frame.cameraNear;
  let far = frame.cameraFar;
  return (far * near) / (far - d * (far - near));
}

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  // Final normal from summed gradient.
  let N = normalize(vec3f(-in.sumGradient.x, 1.0, -in.sumGradient.y));
  let V = normalize(frame.cameraPosition - in.worldPos);
  let cosTheta = clamp(dot(N, V), 0.0, 1.0);

  let F0 = fluid.fresnelF0;
  let fresnel = F0 + (1.0 - F0) * pow(1.0 - cosTheta, 5.0);

  // Screen-space refraction.
  let dimsU = textureDimensions(sceneCopy);
  let dimW = f32(dimsU.x);
  let dimH = f32(dimsU.y);
  let baseUv = vec2f(in.clipPos.x / dimW, in.clipPos.y / dimH);
  let pixelOffset = N.xz * (fluid.refractionStrength / max(0.5, in.viewZ));
  let refractUv = clamp(
    baseUv + vec2f(pixelOffset.x / dimW, pixelOffset.y / dimH),
    vec2f(0.0),
    vec2f(1.0),
  );
  let sceneColor = textureSampleLevel(sceneCopy, sceneSampler, refractUv, 0.0).rgb;

  let waterTint = mix(fluid.shallowColor, fluid.deepColor, 1.0 - cosTheta);
  let refracted = sceneColor * waterTint;

  // Sky reflection.
  let R = reflect(-V, N);
  let sky = skyReflection(R, frame.keyLightDir) * fluid.reflectionTint;

  var color = mix(refracted, sky, fresnel * fluid.reflectionStrength);

  // Direct sun specular.
  let H = normalize(V + frame.keyLightDir);
  let specDot = max(0.0, dot(N, H));
  let spec = pow(specDot, fluid.specularExponent) * fluid.specularIntensity;
  color = color + frame.keyLightColor * spec;

  // SSS wrap-light: brightens crests when the sun is behind them
  // (back-scattered through thin fluid). Modulated by upward wave
  // displacement so flat fluid doesn't get a constant green tint.
  let lightBackV = -frame.keyLightDir;
  let wrap = clamp(dot(N, lightBackV) * 0.5 + 0.5, 0.0, 1.0);
  let viewBack = clamp(dot(V, lightBackV), 0.0, 1.0);
  let heightFactor = clamp(in.waveHeight * 0.6 + 0.3, 0.0, 1.0);
  let sssAmount = wrap * viewBack * heightFactor * fluid.sssStrength;
  let sssTint = vec3f(fluid.sssColorR, fluid.sssColorG, fluid.sssColorB);
  color = color + frame.keyLightColor * sssTint * sssAmount;

  // Depth-edge foam: sample sceneDepth at the same screen-space UV as
  // the refraction to find the distance to the geometry behind the
  // fluid, compare to this fragment's distance. Where the gap is small
  // (fluid is "thin"), add foam.
  let depthSample = textureLoad(sceneDepthTex, vec2i(in.clipPos.xy), 0);
  let sceneViewZ = linearizeDepth(depthSample);
  let waterDepth = max(0.0, sceneViewZ - in.viewZ);
  let foamMask = 1.0 - clamp(waterDepth / max(0.001, fluid.foamThickness), 0.0, 1.0);
  let foamAmount = pow(foamMask, 2.0) * fluid.foamStrength;
  let foamColor = vec3f(1.0, 1.0, 1.0);
  color = mix(color, foamColor, foamAmount);

  // Engine fog.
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

type CascadeGpu = {
  h0Buffer: GPUBuffer;
  h0NegBuffer: GPUBuffer;
  htBuffer: GPUBuffer;
  htPingPongBuffer: GPUBuffer;
  dxBuffer: GPUBuffer;
  dxPingPongBuffer: GPUBuffer;
  dzBuffer: GPUBuffer;
  dzPingPongBuffer: GPUBuffer;
  fieldBuffer: GPUBuffer;
  spectrumUniformBuffer: GPUBuffer;
  timeUniformBuffer: GPUBuffer;
  packUniformBuffer: GPUBuffer;
  bakeBindGroup: GPUBindGroup;
  timeStepBindGroup: GPUBindGroup;
  htButterflyBindGroupAB: GPUBindGroup;
  htButterflyBindGroupBA: GPUBindGroup;
  dxButterflyBindGroupAB: GPUBindGroup;
  dxButterflyBindGroupBA: GPUBindGroup;
  dzButterflyBindGroupAB: GPUBindGroup;
  dzButterflyBindGroupBA: GPUBindGroup;
  packBindGroupFromA: GPUBindGroup;
  packBindGroupFromB: GPUBindGroup;
};

type GpuResources = {
  device: GPUDevice;
  bakePipeline: GPUComputePipeline;
  timeStepPipeline: GPUComputePipeline;
  butterflyPipeline: GPUComputePipeline;
  packPipeline: GPUComputePipeline;
  // Shared butterfly uniform buffer (per-pass slots, dynamic-offset addressed).
  butterflyUniformBuffer: GPUBuffer;
  // Per-cascade GPU state.
  cascades: CascadeGpu[];
  // Render pipeline + bindings.
  renderPipeline: GPURenderPipeline;
  renderBindGroupLayout: GPUBindGroupLayout;
  renderBindGroup: GPUBindGroup | null;
  cachedSceneTextureSize: { width: number; height: number; format: GPUTextureFormat } | null;
  cachedSceneDepthSize: { width: number; height: number; format: GPUTextureFormat } | null;
  cachedSceneDepthView: GPUTextureView | null;
  fluidUniformBuffer: GPUBuffer;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  sampler: GPUSampler;
  sceneCopy: { texture: GPUTexture; view: GPUTextureView } | null;
  cachedFrameBuffer: GPUBuffer | null;
};

export class FluidSurface {
  /** Stages the user must add to `engineOptions.webGpuStages`. */
  readonly stages: WebGpuStage[];

  // Persisted parameters.
  private size: number;
  private gridResolution: number;
  private log2N: number;
  private heightY: number;
  private windDirectionDegrees: number;
  private windSpeed: number;
  private amplitude: number;
  private cascades: FluidSurfaceCascade[];
  private seed: number;
  private material: FluidMaterial;

  private spectrumDirty = true;
  private fluidUniformsDirty = true;

  private gpu: GpuResources | null = null;
  private disposed = false;

  constructor(options: FluidSurfaceOptions) {
    this.size = options.size;

    const requested = Math.max(2, Math.floor(options.gridResolution ?? 256));
    if (!isPowerOfTwo(requested)) {
      throw new Error(
        `FluidSurface: gridResolution must be a power of two (got ${requested}). ` +
        `Try 64, 128, 256, or 512.`,
      );
    }
    this.gridResolution = requested;
    this.log2N = log2u(requested);

    this.heightY = options.height ?? 0;
    this.windDirectionDegrees = options.windDirectionDegrees ?? 0;
    this.windSpeed = options.windSpeed ?? 8;
    this.amplitude = options.amplitude ?? 0.4;
    this.seed = options.seed ?? 1;
    this.material = options.material ?? createDefaultFluidMaterial();

    const requestedCascades = options.cascades ?? DEFAULT_CASCADES;
    if (requestedCascades.length !== CASCADE_COUNT) {
      throw new Error(
        `FluidSurface: cascades must contain exactly ${CASCADE_COUNT} entries (got ${requestedCascades.length}).`,
      );
    }
    this.cascades = requestedCascades.map((c) => ({
      tileRepeats: Math.max(1, c.tileRepeats),
      weight: Math.max(0, c.weight),
      windDirectionOffsetDegrees: c.windDirectionOffsetDegrees ?? 0,
    }));

    this.stages = [
      this.makeComputeStage(),
      this.makeRenderStage(),
    ];
  }

  /** Mutate one or more spectrum / placement options. */
  setOptions(
    next: Partial<
      Omit<FluidSurfaceOptions, 'size' | 'gridResolution' | 'material' | 'seed'>
    > & { material?: Partial<FluidMaterial> },
  ): void {
    if (next.height !== undefined) this.heightY = next.height;
    if (next.amplitude !== undefined) this.amplitude = next.amplitude;

    let spectrumDirty = false;
    if (next.windDirectionDegrees !== undefined) { this.windDirectionDegrees = next.windDirectionDegrees; spectrumDirty = true; }
    if (next.windSpeed !== undefined) { this.windSpeed = next.windSpeed; spectrumDirty = true; }
    if (next.cascades !== undefined) {
      if (next.cascades.length !== CASCADE_COUNT) {
        throw new Error(
          `FluidSurface.setOptions: cascades must contain exactly ${CASCADE_COUNT} entries (got ${next.cascades.length}).`,
        );
      }
      this.cascades = next.cascades.map((c) => ({
        tileRepeats: Math.max(1, c.tileRepeats),
        weight: Math.max(0, c.weight),
        windDirectionOffsetDegrees: c.windDirectionOffsetDegrees ?? 0,
      }));
      spectrumDirty = true;
    }
    if (spectrumDirty) this.spectrumDirty = true;

    if (next.material) {
      this.material = { ...this.material, ...next.material };
    }
    this.fluidUniformsDirty = true;
  }

  dispose(): void {
    this.disposed = true;
    if (!this.gpu) return;
    for (const c of this.gpu.cascades) {
      c.h0Buffer.destroy();
      c.h0NegBuffer.destroy();
      c.htBuffer.destroy();
      c.htPingPongBuffer.destroy();
      c.dxBuffer.destroy();
      c.dxPingPongBuffer.destroy();
      c.dzBuffer.destroy();
      c.dzPingPongBuffer.destroy();
      c.fieldBuffer.destroy();
      c.spectrumUniformBuffer.destroy();
      c.timeUniformBuffer.destroy();
      c.packUniformBuffer.destroy();
    }
    this.gpu.butterflyUniformBuffer.destroy();
    this.gpu.fluidUniformBuffer.destroy();
    this.gpu.vertexBuffer.destroy();
    this.gpu.indexBuffer.destroy();
    this.gpu.sceneCopy?.texture.destroy();
    this.gpu = null;
  }

  // ── Stage factories ─────────────────────────────────────────────────────

  private makeComputeStage(): WebGpuStage {
    return {
      name: 'fluid-fft',
      injectionPoint: 'pre-scene',
      execute: (ctx: WebGpuStageContext) => {
        if (this.disposed) return;
        this.ensureGpu(ctx.device);
        if (!this.gpu) return;

        const N = this.gridResolution;
        const groups = Math.ceil(N / WORKGROUP_SIZE);
        const meshVerts = N + 1;
        const packGroups = Math.ceil(meshVerts / WORKGROUP_SIZE);

        this.uploadAllPerFrameUniforms(ctx.timeSeconds);

        const encoder = ctx.encoder;

        // Per-cascade FFT pipeline: bake (if dirty) → time-step → log2(N)
        // horizontal + log2(N) vertical Stockham passes → pack.
        for (let ci = 0; ci < CASCADE_COUNT; ci += 1) {
          const c = this.gpu.cascades[ci];

          if (this.spectrumDirty) {
            this.uploadSpectrumUniforms(ci);
            const pass = encoder.beginComputePass({ label: `fluid-bake-${ci}` });
            pass.setPipeline(this.gpu.bakePipeline);
            pass.setBindGroup(0, c.bakeBindGroup);
            pass.dispatchWorkgroups(groups, groups);
            pass.end();
          }

          {
            const pass = encoder.beginComputePass({ label: `fluid-timestep-${ci}` });
            pass.setPipeline(this.gpu.timeStepPipeline);
            pass.setBindGroup(0, c.timeStepBindGroup);
            pass.dispatchWorkgroups(groups, groups);
            pass.end();
          }

          let srcIsA = true;
          const totalPasses = this.log2N * 2;
          // Run the same Stockham IFFT chain three times — once for each
          // of the height, Dx, Dz spectra. They share the per-pass
          // butterfly uniform slots, so srcIsA parity ends up identical
          // across channels.
          const channelPairs: Array<{ ab: GPUBindGroup; ba: GPUBindGroup }> = [
            { ab: c.htButterflyBindGroupAB, ba: c.htButterflyBindGroupBA },
            { ab: c.dxButterflyBindGroupAB, ba: c.dxButterflyBindGroupBA },
            { ab: c.dzButterflyBindGroupAB, ba: c.dzButterflyBindGroupBA },
          ];
          for (const channel of channelPairs) {
            srcIsA = true;
            for (let pi = 0; pi < totalPasses; pi += 1) {
              const slotOffset = pi * BUTTERFLY_SLOT_BYTES;
              const bg = srcIsA ? channel.ab : channel.ba;
              const pass = encoder.beginComputePass({ label: `fluid-bf-${ci}-${pi}` });
              pass.setPipeline(this.gpu.butterflyPipeline);
              pass.setBindGroup(0, bg, [slotOffset]);
              pass.dispatchWorkgroups(groups, groups);
              pass.end();
              srcIsA = !srcIsA;
            }
          }

          {
            const finalIsA = srcIsA;
            const packBg = finalIsA ? c.packBindGroupFromA : c.packBindGroupFromB;
            const pass = encoder.beginComputePass({ label: `fluid-pack-${ci}` });
            pass.setPipeline(this.gpu.packPipeline);
            pass.setBindGroup(0, packBg);
            pass.dispatchWorkgroups(packGroups, packGroups);
            pass.end();
          }
        }

        // Spectrum dirty bit clears AFTER all cascades have been baked.
        this.spectrumDirty = false;
      },
    };
  }

  private makeRenderStage(): WebGpuStage {
    return {
      name: 'fluid-shading',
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

        if (this.fluidUniformsDirty) {
          this.uploadFluidUniforms();
          this.fluidUniformsDirty = false;
        }

        const sceneHdr = ctx.resources.get<{ texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat }>('scene-hdr');
        const sceneDepth = ctx.resources.get<{ texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat }>('scene-depth');
        const frameBuffer = ctx.resources.get<GPUBuffer>('scene-frame-uniforms');
        if (!sceneHdr || !sceneDepth || !frameBuffer) return;

        this.ensureSceneCopy(ctx.device, sceneHdr);
        if (!this.gpu.sceneCopy) return;

        // Cache the sceneDepth view as a depth-only view (so it can bind
        // to texture_depth_2d). The renderer's resource view may be a
        // combined depth-stencil view; we always create our own.
        const depthSizeChanged = !this.gpu.cachedSceneDepthSize
          || this.gpu.cachedSceneDepthSize.width !== sceneDepth.texture.width
          || this.gpu.cachedSceneDepthSize.height !== sceneDepth.texture.height
          || this.gpu.cachedSceneDepthSize.format !== sceneDepth.format;
        if (depthSizeChanged || !this.gpu.cachedSceneDepthView) {
          this.gpu.cachedSceneDepthView = sceneDepth.texture.createView({ aspect: 'depth-only' });
          this.gpu.cachedSceneDepthSize = {
            width: sceneDepth.texture.width,
            height: sceneDepth.texture.height,
            format: sceneDepth.format,
          };
          this.gpu.renderBindGroup = null;
        }

        ctx.encoder.copyTextureToTexture(
          { texture: sceneHdr.texture },
          { texture: this.gpu.sceneCopy.texture },
          { width: sceneHdr.texture.width, height: sceneHdr.texture.height, depthOrArrayLayers: 1 },
        );

        if (
          this.gpu.renderBindGroup === null
          || this.gpu.cachedFrameBuffer !== frameBuffer
        ) {
          this.gpu.renderBindGroup = ctx.device.createBindGroup({
            label: 'fluid-render-bg',
            layout: this.gpu.renderBindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: frameBuffer } },
              { binding: 1, resource: { buffer: this.gpu.fluidUniformBuffer } },
              { binding: 2, resource: { buffer: this.gpu.cascades[0].fieldBuffer } },
              { binding: 3, resource: { buffer: this.gpu.cascades[1].fieldBuffer } },
              { binding: 4, resource: { buffer: this.gpu.cascades[2].fieldBuffer } },
              { binding: 5, resource: this.gpu.sceneCopy.view },
              { binding: 6, resource: this.gpu.cachedSceneDepthView! },
              { binding: 7, resource: this.gpu.sampler },
            ],
          });
          this.gpu.cachedFrameBuffer = frameBuffer;
        }

        const pass = ctx.encoder.beginRenderPass({
          label: 'fluid-shading',
          colorAttachments: [
            {
              view: sceneHdr.view,
              loadOp: 'load',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: sceneDepth.view,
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

    const N = this.gridResolution;
    const meshVerts = N + 1;
    const fieldCells = meshVerts * meshVerts;
    const spectrumCells = N * N;
    const complexBufferBytes = spectrumCells * 2 * 4;
    const fftPasses = this.log2N * 2;
    const butterflyBufferBytes = fftPasses * BUTTERFLY_SLOT_BYTES;

    // ── Pipelines (shared across cascades) ──
    const bakeLayout = device.createBindGroupLayout({
      label: 'fluid-bake-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const bakePipeline = device.createComputePipeline({
      label: 'fluid-bake-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bakeLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'fluid-bake', code: OCEAN_SPECTRUM_BAKE_SHADER }),
        entryPoint: 'csMain',
      },
    });

    const timeStepLayout = device.createBindGroupLayout({
      label: 'fluid-timestep-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const timeStepPipeline = device.createComputePipeline({
      label: 'fluid-timestep-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [timeStepLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'fluid-timestep', code: OCEAN_TIME_STEP_SHADER }),
        entryPoint: 'csMain',
      },
    });

    const butterflyLayout = device.createBindGroupLayout({
      label: 'fluid-butterfly-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'uniform',
            hasDynamicOffset: true,
            minBindingSize: 16,
          },
        },
      ],
    });
    const butterflyPipeline = device.createComputePipeline({
      label: 'fluid-butterfly-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [butterflyLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'fluid-butterfly', code: OCEAN_BUTTERFLY_SHADER }),
        entryPoint: 'csMain',
      },
    });

    const packLayout = device.createBindGroupLayout({
      label: 'fluid-pack-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const packPipeline = device.createComputePipeline({
      label: 'fluid-pack-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [packLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'fluid-pack', code: OCEAN_PACK_SHADER }),
        entryPoint: 'csMain',
      },
    });

    // Shared butterfly uniform buffer (per-pass slots).
    const butterflyUniformBuffer = device.createBuffer({
      label: 'fluid-butterfly-uniform',
      size: butterflyBufferBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // ── Per-cascade buffers + bind groups ──
    const cascades: CascadeGpu[] = [];
    for (let ci = 0; ci < CASCADE_COUNT; ci += 1) {
      const h0Buffer = device.createBuffer({ label: `fluid-h0-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const h0NegBuffer = device.createBuffer({ label: `fluid-h0-neg-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const htBuffer = device.createBuffer({ label: `fluid-ht-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const htPingPongBuffer = device.createBuffer({ label: `fluid-ht-pp-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const dxBuffer = device.createBuffer({ label: `fluid-dx-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const dxPingPongBuffer = device.createBuffer({ label: `fluid-dx-pp-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const dzBuffer = device.createBuffer({ label: `fluid-dz-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const dzPingPongBuffer = device.createBuffer({ label: `fluid-dz-pp-${ci}`, size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
      const fieldBuffer = device.createBuffer({
        label: `fluid-field-${ci}`,
        size: fieldCells * FIELD_FLOATS_PER_CELL * 4,
        usage: GPUBufferUsage.STORAGE,
      });
      const spectrumUniformBuffer = device.createBuffer({
        label: `fluid-spectrum-uniform-${ci}`,
        size: SPECTRUM_UNIFORM_FLOAT_COUNT * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const timeUniformBuffer = device.createBuffer({
        label: `fluid-time-uniform-${ci}`,
        size: TIME_UNIFORM_FLOAT_COUNT * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const packUniformBuffer = device.createBuffer({
        label: `fluid-pack-uniform-${ci}`,
        size: PACK_UNIFORM_FLOAT_COUNT * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const bakeBindGroup = device.createBindGroup({
        label: `fluid-bake-bg-${ci}`,
        layout: bakeLayout,
        entries: [
          { binding: 0, resource: { buffer: h0Buffer } },
          { binding: 1, resource: { buffer: h0NegBuffer } },
          { binding: 2, resource: { buffer: spectrumUniformBuffer } },
        ],
      });
      const timeStepBindGroup = device.createBindGroup({
        label: `fluid-timestep-bg-${ci}`,
        layout: timeStepLayout,
        entries: [
          { binding: 0, resource: { buffer: h0Buffer } },
          { binding: 1, resource: { buffer: h0NegBuffer } },
          { binding: 2, resource: { buffer: htBuffer } },
          { binding: 3, resource: { buffer: dxBuffer } },
          { binding: 4, resource: { buffer: dzBuffer } },
          { binding: 5, resource: { buffer: timeUniformBuffer } },
        ],
      });
      const makeBfPair = (a: GPUBuffer, b: GPUBuffer, label: string) => ({
        ab: device.createBindGroup({
          label: `fluid-bf-${label}-AB-${ci}`,
          layout: butterflyLayout,
          entries: [
            { binding: 0, resource: { buffer: a } },
            { binding: 1, resource: { buffer: b } },
            { binding: 2, resource: { buffer: butterflyUniformBuffer, size: 16 } },
          ],
        }),
        ba: device.createBindGroup({
          label: `fluid-bf-${label}-BA-${ci}`,
          layout: butterflyLayout,
          entries: [
            { binding: 0, resource: { buffer: b } },
            { binding: 1, resource: { buffer: a } },
            { binding: 2, resource: { buffer: butterflyUniformBuffer, size: 16 } },
          ],
        }),
      });
      const htBfPair = makeBfPair(htBuffer, htPingPongBuffer, 'h');
      const dxBfPair = makeBfPair(dxBuffer, dxPingPongBuffer, 'dx');
      const dzBfPair = makeBfPair(dzBuffer, dzPingPongBuffer, 'dz');
      const packBindGroupFromA = device.createBindGroup({
        label: `fluid-pack-bg-A-${ci}`,
        layout: packLayout,
        entries: [
          { binding: 0, resource: { buffer: htBuffer } },
          { binding: 1, resource: { buffer: dxBuffer } },
          { binding: 2, resource: { buffer: dzBuffer } },
          { binding: 3, resource: { buffer: fieldBuffer } },
          { binding: 4, resource: { buffer: packUniformBuffer } },
        ],
      });
      const packBindGroupFromB = device.createBindGroup({
        label: `fluid-pack-bg-B-${ci}`,
        layout: packLayout,
        entries: [
          { binding: 0, resource: { buffer: htPingPongBuffer } },
          { binding: 1, resource: { buffer: dxPingPongBuffer } },
          { binding: 2, resource: { buffer: dzPingPongBuffer } },
          { binding: 3, resource: { buffer: fieldBuffer } },
          { binding: 4, resource: { buffer: packUniformBuffer } },
        ],
      });

      cascades.push({
        h0Buffer, h0NegBuffer,
        htBuffer, htPingPongBuffer,
        dxBuffer, dxPingPongBuffer,
        dzBuffer, dzPingPongBuffer,
        fieldBuffer,
        spectrumUniformBuffer, timeUniformBuffer, packUniformBuffer,
        bakeBindGroup, timeStepBindGroup,
        htButterflyBindGroupAB: htBfPair.ab, htButterflyBindGroupBA: htBfPair.ba,
        dxButterflyBindGroupAB: dxBfPair.ab, dxButterflyBindGroupBA: dxBfPair.ba,
        dzButterflyBindGroupAB: dzBfPair.ab, dzButterflyBindGroupBA: dzBfPair.ba,
        packBindGroupFromA, packBindGroupFromB,
      });
    }

    // Mesh buffers.
    const planeUVs = buildPlaneUVs(this.gridResolution);
    const planeIndices = buildPlaneIndices(this.gridResolution);
    const vertexBuffer = device.createBuffer({
      label: 'fluid-vertices',
      size: planeUVs.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vertexBuffer, 0, planeUVs as BufferSource);
    const indexBuffer = device.createBuffer({
      label: 'fluid-indices',
      size: planeIndices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(indexBuffer, 0, planeIndices as BufferSource);

    const fluidUniformBuffer = device.createBuffer({
      label: 'fluid-fluid-uniform',
      size: FLUID_UNIFORM_FLOAT_COUNT * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // ── Render pipeline ──
    const renderBindGroupLayout = device.createBindGroupLayout({
      label: 'fluid-render-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const renderModule = device.createShaderModule({ label: 'fluid-render', code: OCEAN_RENDER_SHADER });
    const renderPipeline = device.createRenderPipeline({
      label: 'fluid-render-pipeline',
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
      label: 'fluid-scene-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.gpu = {
      device,
      bakePipeline, timeStepPipeline, butterflyPipeline, packPipeline,
      butterflyUniformBuffer,
      cascades,
      renderPipeline, renderBindGroupLayout, renderBindGroup: null,
      cachedSceneTextureSize: null,
      cachedSceneDepthSize: null,
      cachedSceneDepthView: null,
      fluidUniformBuffer,
      vertexBuffer, indexBuffer, indexCount: planeIndices.length,
      sampler, sceneCopy: null, cachedFrameBuffer: null,
    };
  }

  // ── Per-frame uniform uploads ───────────────────────────────────────────

  private uploadAllPerFrameUniforms(timeSeconds: number): void {
    if (!this.gpu) return;
    const N = this.gridResolution;

    // Per-cascade time-step + pack params.
    const t = new Float32Array(TIME_UNIFORM_FLOAT_COUNT);
    const p = new Float32Array(PACK_UNIFORM_FLOAT_COUNT);
    for (let ci = 0; ci < CASCADE_COUNT; ci += 1) {
      const c = this.cascades[ci];
      const spectrumSize = this.size / c.tileRepeats;

      t[0] = N;
      t[1] = spectrumSize;
      t[2] = timeSeconds;
      t[3] = 0;
      this.gpu.device.queue.writeBuffer(this.gpu.cascades[ci].timeUniformBuffer, 0, t);

      const cellSize = spectrumSize / N;
      p[0] = N;
      p[1] = N + 1;
      p[2] = 1.0 / (N * N);
      p[3] = cellSize;
      // Per-cascade weight × global amplitude × baseline gain. Smaller
      // cascades are perceptually subtler at the same energy, so weights
      // already dial them back.
      p[4] = c.weight * this.amplitude * 1000.0;
      p[5] = this.material.choppyScale;
      p[6] = 0;
      p[7] = 0;
      this.gpu.device.queue.writeBuffer(this.gpu.cascades[ci].packUniformBuffer, 0, p);
    }

    // Butterfly slots — same for every cascade (depends only on N + pass).
    const totalPasses = this.log2N * 2;
    const slotData = new Float32Array(BUTTERFLY_FLOATS_PER_SLOT);
    for (let pi = 0; pi < totalPasses; pi += 1) {
      const horizontalPass = pi < this.log2N;
      const passIndex = horizontalPass ? pi : pi - this.log2N;
      slotData[0] = N;
      slotData[1] = passIndex;
      slotData[2] = horizontalPass ? 0 : 1;
      slotData[3] = 1; // IFFT
      this.gpu.device.queue.writeBuffer(
        this.gpu.butterflyUniformBuffer,
        pi * BUTTERFLY_SLOT_BYTES,
        slotData,
      );
    }
  }

  private uploadSpectrumUniforms(cascadeIdx: number): void {
    if (!this.gpu) return;
    const c = this.cascades[cascadeIdx];
    const cascadeDeg = this.windDirectionDegrees + (c.windDirectionOffsetDegrees ?? 0);
    const windRad = (cascadeDeg * Math.PI) / 180;
    const windDirX = Math.cos(windRad);
    const windDirZ = Math.sin(windRad);
    const spectrumSize = this.size / c.tileRepeats;
    const A = 4.0;
    const u = new Float32Array(SPECTRUM_UNIFORM_FLOAT_COUNT);
    u[0] = spectrumSize;
    u[1] = windDirX;
    u[2] = windDirZ;
    u[3] = Math.max(0.001, this.windSpeed);
    u[4] = A;
    u[5] = this.gridResolution;
    // Per-cascade seed offset so cascades have decorrelated noise.
    u[6] = this.seed + cascadeIdx * 1009.0;
    // Suppress spectrum components at wavelengths smaller than ~1 cell of
    // this cascade, which would otherwise alias.
    u[7] = (spectrumSize / this.gridResolution) * 0.5;
    this.gpu.device.queue.writeBuffer(this.gpu.cascades[cascadeIdx].spectrumUniformBuffer, 0, u);
  }

  private uploadFluidUniforms(): void {
    if (!this.gpu) return;
    const meshVerts = this.gridResolution + 1;
    const u = new Float32Array(FLUID_UNIFORM_FLOAT_COUNT);
    // tile placement
    u[0] = this.size;
    u[1] = this.size * 0.5;
    u[2] = this.heightY;
    u[3] = meshVerts;
    // material
    const m = this.material;
    u[4] = m.deepColor[0]; u[5] = m.deepColor[1]; u[6] = m.deepColor[2];
    u[7] = m.fresnelF0;
    u[8] = m.shallowColor[0]; u[9] = m.shallowColor[1]; u[10] = m.shallowColor[2];
    u[11] = m.reflectionStrength;
    u[12] = m.reflectionTint[0]; u[13] = m.reflectionTint[1]; u[14] = m.reflectionTint[2];
    u[15] = m.refractionStrength;
    u[16] = m.specularExponent;
    u[17] = m.specularIntensity;
    u[18] = m.sssStrength;
    u[19] = m.foamStrength;
    // cascade tile repeats (vec4)
    u[20] = this.cascades[0].tileRepeats;
    u[21] = this.cascades[1].tileRepeats;
    u[22] = this.cascades[2].tileRepeats;
    u[23] = 0;
    // cascade weights (vec4) — already baked into pack-pass amplitudeScale,
    // but the vertex shader still scales by them so geometry sums match
    // the gradient sums correctly. Set to 1 here since scaling already
    // happened at pack time.
    u[24] = 1; u[25] = 1; u[26] = 1; u[27] = 0;
    // foam thickness + sss tint
    u[28] = m.foamThickness;
    u[29] = m.sssColor[0];
    u[30] = m.sssColor[1];
    u[31] = m.sssColor[2];
    this.gpu.device.queue.writeBuffer(this.gpu.fluidUniformBuffer, 0, u);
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
      label: 'fluid-scene-copy',
      size: { width: w, height: h, depthOrArrayLayers: 1 },
      format: sceneHdr.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.gpu.sceneCopy = { texture, view: texture.createView() };
    this.gpu.cachedSceneTextureSize = { width: w, height: h, format: sceneHdr.format };
    this.gpu.renderBindGroup = null;
  }
}

