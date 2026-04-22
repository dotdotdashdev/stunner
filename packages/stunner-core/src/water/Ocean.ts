// Ocean: a GPU-driven animated water surface with realistic shading.
//
// Phase 2B architecture (Tessendorf IFFT, GPU end-to-end):
//
//   1. **Spectrum bake** (compute, run once per spectrum change).
//      Generates the initial Phillips-spectrum complex amplitudes
//      `h0(k)` and `h0(-k)*` for every frequency cell. Random Gaussian
//      noise is hashed deterministically from the cell index + seed so we
//      don't need a CPU upload of random numbers.
//
//   2. **Spectrum time-step** (compute, run every frame).
//      Evolves `h0` to the time-dependent spectrum
//          h(k, t) = h0(k) · e^{ iωt} + h0(-k)* · e^{-iωt}
//      with deep-water dispersion ω = √(g·|k|), and writes the result
//      into the IFFT input buffer.
//
//   3. **2D inverse FFT** via Stockham auto-sort radix-2 butterflies
//      (no bit-reversal). Two ping-pong buffers; `log2(N)` horizontal
//      passes followed by `log2(N)` vertical passes. All passes share a
//      single uniform buffer, indexed via dynamic offsets.
//
//   4. **Pack pass** (compute) reads the final spatial-domain buffer,
//      multiplies in the (-1)^(x+z) sign correction needed because the
//      spectrum is centred at N/2, computes finite-difference normals,
//      and writes the conventional `oceanField` layout (1 vec4 displace
//      + 1 vec4 normal per cell). The render stage is unchanged from
//      phase 2 — it still bilinear-samples this field and applies
//      Schlick Fresnel + scene-color refraction + procedural sky
//      reflection + sun specular + engine fog.
//
// `gridResolution` must be a power of two (default 256). The mesh has
// `(gridResolution + 1)²` vertices; the field is `gridResolution²` cells
// laid out in row-major order. Vertex (i, j) samples field cell
// (i mod N, j mod N), which makes the seam at i=N or j=N tile perfectly.
//
// Public surface (unchanged from phase 2):
//
//   const ocean = new Ocean({ size: 100, height: 0.5, ... });
//   engineOptions.webGpuStages = [...other, ...ocean.stages];
//   ocean.setOptions({ amplitude: 0.6, windSpeed: 12 });
//   ocean.dispose();
//
// Ocean does NOT participate in the standard scene-mesh draw path —
// `scene.meshes` should not contain anything from Ocean. The water draws
// itself from its own pre-post stage, after all opaque + transparent
// scene geometry has settled into `scene-hdr`.

import type {
  WebGpuStage,
  WebGpuStageContext,
} from '../renderer/post/WebGpuPostGraph';
import { createDefaultWaterMaterial, type WaterMaterial } from './WaterTypes';

const GRAVITY = 9.81;
const WORKGROUP_SIZE = 8;
const FIELD_FLOATS_PER_CELL = 8; // 2 vec4 per cell (displacement + normal).
const WATER_UNIFORM_FLOAT_COUNT = 24;
const SPECTRUM_UNIFORM_FLOAT_COUNT = 8;
const TIME_UNIFORM_FLOAT_COUNT = 4;
const PACK_UNIFORM_FLOAT_COUNT = 8;
// One slot per FFT pass. Sized at the WebGPU minimum dynamic uniform
// alignment so we can address each slot via a single dynamic offset on a
// shared bind group.
const BUTTERFLY_SLOT_BYTES = 256;
const BUTTERFLY_FLOATS_PER_SLOT = BUTTERFLY_SLOT_BYTES / 4;

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;
const log2u = (n: number): number => Math.round(Math.log2(n));

export type OceanOptions = {
  /** Tile size in world units (XZ). The plane is centred at the origin. */
  size: number;
  /**
   * Vertex/sample resolution along each axis. Must be a power of two.
   * Vertex count is `(gridResolution + 1)²`. 256 ≈ 65k verts, ~0.4m per
   * cell at size 100. Larger N = sharper waves but quadratic GPU cost.
   */
  gridResolution?: number;
  /** Calm-water Y in world units. Vertex displacement is added on top. */
  height?: number;
  /** Wind direction in degrees. 0 = +X, 90 = +Z. */
  windDirectionDegrees?: number;
  /** Wind speed in m/s. Drives the Phillips spectrum scale. */
  windSpeed?: number;
  /** Master amplitude multiplier for the spectrum. */
  amplitude?: number;
  /**
   * How many times the FFT wave field tiles across the visible mesh on
   * each axis. The Phillips spectrum is computed over a domain of
   * `size / tileRepeats`, then the field is repeated by wrapping UVs in
   * the vertex shader. Higher values = more visible wave detail per
   * surface area, at the cost of obvious periodicity. Default 1 (no
   * repeat). Sensible range 1–8.
   */
  tileRepeats?: number;
  /** Optional water material; defaults to `createDefaultWaterMaterial()`. */
  material?: WaterMaterial;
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

// Hash a 2D unsigned coord into a uniform [0,1)^2 pair.
fn hash22(p: vec2u) -> vec2f {
  var v: vec2u = p * vec2u(73856093u, 19349663u);
  v = (v ^ (v >> vec2u(16u))) * vec2u(2654435769u);
  v = v ^ (v >> vec2u(16u));
  return vec2f(v) / 4294967296.0;
}

// Box-Muller transform: 2 uniform samples → 2 standard-normal samples.
fn gaussian2(p: vec2u, salt: u32) -> vec2f {
  let u = hash22(p + vec2u(salt));
  let u1 = max(u.x, 1e-7);
  let mag = sqrt(-2.0 * log(u1));
  let ang = TWO_PI * u.y;
  return vec2f(mag * cos(ang), mag * sin(ang));
}

// Map an FFT bin index n in [0, N) to a wave-vector component for tile
// length L. Natural FFT layout: positive frequencies in [0, N/2),
// negative frequencies in [N/2, N).
fn k_for(n: u32, N: u32, L: f32) -> f32 {
  let half = N / 2u;
  let signed_n = select(i32(n) - i32(N), i32(n), n < half);
  return TWO_PI * f32(signed_n) / L;
}
`;

// ── Spectrum bake (one-shot per spectrum change) ──────────────────────────
//
// Writes:
//   h0[idx]    = h0(k)   — complex
//   h0Neg[idx] = h0(-k)* — complex (precomputed conjugate to avoid a
//                          gather at time-step time)
//
// Phillips spectrum (Tessendorf 2001):
//   P(k) = A · exp(-1/(kL)²) / |k|⁴ · |k̂·ŵ|²
// with L = V²/g, optionally damped at very small wavelengths to keep the
// IFFT well-behaved.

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
  // Suppress wavelengths smaller than smallCutoff (Tessendorf eq. 41).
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

  let seedU = bitcast<u32>(params.seed) ^ 0x9E3779B9u;
  let r1 = gaussian2(gid.xy, seedU);
  let r2 = gaussian2(gid.xy, seedU ^ 0x85EBCA6Bu);

  let h0K = r1 * sqrt(pK * 0.5);
  let h0NK = r2 * sqrt(pNK * 0.5);

  h0[idx] = h0K;
  // h0(-k)* — precomputed conjugate.
  h0Neg[idx] = vec2f(h0NK.x, -h0NK.y);
}
`;

// ── Spectrum time-step (every frame) ──────────────────────────────────────
//
// Writes the time-evolved spectrum into the FFT input buffer.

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
@group(0) @binding(3) var<uniform> params: TimeParams;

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
  ht[idx] = complex_mul(h0_k, expPos) + complex_mul(h0_nk, expNeg);
}
`;

// ── Stockham radix-2 butterfly ────────────────────────────────────────────
//
// One pass of a 1D length-N IFFT, applied along X (direction=0) or Y
// (direction=1). Stockham auto-sort means we never need a bit-reversal
// pass — the algorithm naturally produces in-order output after log2(N)
// passes. Cost: extra memory bandwidth (read N, write N each pass) but
// trivial GPU code and no host-side index permutation.

const OCEAN_BUTTERFLY_SHADER = /* wgsl */ `
${COMMON_WGSL}

struct ButterflyParams {
  fftSize: f32,
  passIndex: f32,    // 0 .. log2(N)-1
  direction: f32,    // 0 = horizontal, 1 = vertical
  inverseSign: f32,  // +1.0 for IFFT (positive twiddle), -1.0 for FFT
};

@group(0) @binding(0) var<storage, read> src: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> dst: array<vec2f>;
@group(0) @binding(2) var<uniform> params: ButterflyParams;

@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3u) {
  let N = u32(params.fftSize);
  if (gid.x >= N || gid.y >= N) { return; }

  let p = u32(params.passIndex);
  let m = 1u << (p + 1u);  // butterfly size at this stage
  let mh = m >> 1u;        // half-size

  let dir = u32(params.direction);
  var jFft: u32;
  var rowIdx: u32;
  if (dir == 0u) { jFft = gid.x; rowIdx = gid.y; }
  else           { jFft = gid.y; rowIdx = gid.x; }

  let q = jFft % m;
  let pStart = jFft - q;
  let kInBfly = q % mh;

  // Stockham source layout: even-indexed inputs in [0, N/2),
  // odd-indexed inputs in [N/2, N), both at half-stride.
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
// Reads the final spatial-domain buffer, normalises by 1/N², computes
// finite-difference normals, and writes into the conventional oceanField
// layout consumed by the render shader. No sign flip is needed because
// the spectrum uses natural FFT layout (DC at index 0).

const OCEAN_PACK_SHADER = /* wgsl */ `
${COMMON_WGSL}

struct PackParams {
  fftSize: f32,
  meshVertCount: f32,
  invN2: f32,
  cellSize: f32,
  amplitudeScale: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};

@group(0) @binding(0) var<storage, read> finalBuf: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> field: array<vec4f>;
@group(0) @binding(2) var<uniform> params: PackParams;

fn heightAt(cx: u32, cz: u32, N: u32) -> f32 {
  return finalBuf[cz * N + cx].x * params.invN2 * params.amplitudeScale;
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
  let n = normalize(vec3f(-dHdX, 1.0, -dHdZ));

  let cellIndex = (gid.y * M + gid.x);
  field[cellIndex * 2u + 0u] = vec4f(0.0, h, 0.0, 0.0);
  field[cellIndex * 2u + 1u] = vec4f(n.x, n.y, n.z, 0.0);
}
`;

// ── Render shader (unchanged structurally from phase 2) ───────────────────

const OCEAN_RENDER_SHADER = /* wgsl */ `
// Mirror of the renderer's FrameUniforms struct (see SCENE_UNIFORMS_WGSL
// in WebGpuPostGraph.ts). Stage authors are responsible for keeping this
// in sync; the renderer exposes the buffer at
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
  tileSize: f32, halfTile: f32, baseHeight: f32, meshVertCount: f32,
  // material
  deepColor: vec3f, fresnelF0: f32,
  shallowColor: vec3f, reflectionStrength: f32,
  reflectionTint: vec3f, refractionStrength: f32,
  specularExponent: f32, specularIntensity: f32, tileRepeats: f32, _padB: f32,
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

fn cellIndex(ix: i32, iy: i32, M: i32) -> i32 {
  // Wrap the mesh-resolution sample coords, so vertex (M-1, j) reads the
  // same field cell as vertex (0, j) and the seam tiles seamlessly.
  let cx = ((ix % M) + M) % M;
  let cy = ((iy % M) + M) % M;
  return cy * M + cx;
}

fn sampleField(uv: vec2f) -> FieldSample {
  let M = i32(water.meshVertCount);
  let cellsF = max(1.0, water.meshVertCount - 1.0);
  let fx = clamp(uv.x, 0.0, 1.0) * cellsF;
  let fz = clamp(uv.y, 0.0, 1.0) * cellsF;
  let i0 = i32(floor(fx));
  let j0 = i32(floor(fz));
  let i1 = i0 + 1;
  let j1 = j0 + 1;
  let tx = fx - f32(i0);
  let tz = fz - f32(j0);

  let c00 = u32(cellIndex(i0, j0, M));
  let c10 = u32(cellIndex(i1, j0, M));
  let c01 = u32(cellIndex(i0, j1, M));
  let c11 = u32(cellIndex(i1, j1, M));

  let d00 = field[c00 * 2u + 0u]; let n00 = field[c00 * 2u + 1u];
  let d10 = field[c10 * 2u + 0u]; let n10 = field[c10 * 2u + 1u];
  let d01 = field[c01 * 2u + 0u]; let n01 = field[c01 * 2u + 1u];
  let d11 = field[c11 * 2u + 0u]; let n11 = field[c11 * 2u + 1u];

  let d0 = mix(d00, d10, tx); let d1 = mix(d01, d11, tx);
  let n0 = mix(n00, n10, tx); let n1 = mix(n01, n11, tx);

  var out: FieldSample;
  out.disp = mix(d0, d1, tz);
  let blendedN = mix(n0, n1, tz);
  let nLenSq = dot(blendedN.xyz, blendedN.xyz);
  let safe = select(vec3f(0.0, 1.0, 0.0), blendedN.xyz * inverseSqrt(max(nLenSq, 1e-8)), nLenSq > 1e-6);
  out.normal = vec4f(safe, blendedN.w);
  return out;
}

@vertex fn vsMain(@location(0) uv: vec2f) -> VsOut {
  // Tile the FFT field across the visible mesh. fract() wraps cleanly
  // because the field is computed on a periodic spectrum, so the seam
  // between tiles matches.
  let tiledUv = fract(uv * water.tileRepeats);
  let s = sampleField(tiledUv);
  let restX = uv.x * water.tileSize - water.halfTile;
  let restZ = uv.y * water.tileSize - water.halfTile;
  let worldPos = vec3f(restX + s.disp.x, water.baseHeight + s.disp.y, restZ + s.disp.z);

  // Mirror of the engine's view + projection construction
  // (SCENE_SHADER, vsMain in WebGpuPostGraph.ts).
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
  out.viewZ = -viewZ;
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

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let N = normalize(in.worldNormal);
  let V = normalize(frame.cameraPosition - in.worldPos);
  let cosTheta = clamp(dot(N, V), 0.0, 1.0);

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

  let waterTint = mix(water.shallowColor, water.deepColor, 1.0 - cosTheta);
  let refracted = sceneColor * waterTint;

  let R = reflect(-V, N);
  let sky = skyReflection(R, frame.keyLightDir) * water.reflectionTint;

  var color = mix(refracted, sky, fresnel * water.reflectionStrength);

  let H = normalize(V + frame.keyLightDir);
  let specDot = max(0.0, dot(N, H));
  let spec = pow(specDot, water.specularExponent) * water.specularIntensity;
  color = color + frame.keyLightColor * spec;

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

type GpuResources = {
  device: GPUDevice;
  // Pipelines (one per kernel). Bind group layouts live alongside.
  bakePipeline: GPUComputePipeline;
  bakeBindGroup: GPUBindGroup;
  timeStepPipeline: GPUComputePipeline;
  timeStepBindGroup: GPUBindGroup;
  butterflyPipeline: GPUComputePipeline;
  butterflyBindGroupAB: GPUBindGroup; // src=A, dst=B
  butterflyBindGroupBA: GPUBindGroup; // src=B, dst=A
  packPipeline: GPUComputePipeline;
  packBindGroupFromA: GPUBindGroup;
  packBindGroupFromB: GPUBindGroup;
  // Render pipeline + bindings.
  renderPipeline: GPURenderPipeline;
  renderBindGroupLayout: GPUBindGroupLayout;
  renderBindGroup: GPUBindGroup | null;
  cachedSceneTextureSize: { width: number; height: number; format: GPUTextureFormat } | null;
  // Buffers — FFT working set.
  h0Buffer: GPUBuffer;
  h0NegBuffer: GPUBuffer;
  htBuffer: GPUBuffer;       // time-stepped spectrum, also FFT pass src/dst
  pingPongBuffer: GPUBuffer; // FFT scratch (the "B" side; htBuffer is "A")
  // Buffers — uniforms.
  spectrumUniformBuffer: GPUBuffer; // bake
  timeUniformBuffer: GPUBuffer;     // time step
  butterflyUniformBuffer: GPUBuffer; // shared, dynamic-offset addressed
  packUniformBuffer: GPUBuffer;
  waterUniformBuffer: GPUBuffer;
  // Output field + mesh.
  fieldBuffer: GPUBuffer;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  sampler: GPUSampler;
  sceneCopy: { texture: GPUTexture; view: GPUTextureView } | null;
  cachedFrameBuffer: GPUBuffer | null;
};

export class Ocean {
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
  private tileRepeats: number;
  private seed: number;
  private material: WaterMaterial;

  private spectrumDirty = true;
  private waterUniformsDirty = true;

  private gpu: GpuResources | null = null;
  private disposed = false;

  constructor(options: OceanOptions) {
    this.size = options.size;

    const requested = Math.max(2, Math.floor(options.gridResolution ?? 256));
    if (!isPowerOfTwo(requested)) {
      throw new Error(
        `Ocean: gridResolution must be a power of two (got ${requested}). ` +
        `Try 64, 128, 256, or 512.`,
      );
    }
    this.gridResolution = requested;
    this.log2N = log2u(requested);

    this.heightY = options.height ?? 0;
    this.windDirectionDegrees = options.windDirectionDegrees ?? 0;
    this.windSpeed = options.windSpeed ?? 8;
    this.amplitude = options.amplitude ?? 0.4;
    this.tileRepeats = Math.max(1, options.tileRepeats ?? 1);
    this.seed = options.seed ?? 1;
    this.material = options.material ?? createDefaultWaterMaterial();

    this.stages = [
      this.makeComputeStage(),
      this.makeRenderStage(),
    ];
  }

  /** Mutate one or more spectrum / placement options. */
  setOptions(
    next: Partial<
      Omit<OceanOptions, 'size' | 'gridResolution' | 'material' | 'seed'>
    > & { material?: Partial<WaterMaterial> },
  ): void {
    if (next.height !== undefined) this.heightY = next.height;
    // Amplitude is a post-FFT gain (see uploadAllPerFrameUniforms), so it
    // doesn't require a spectrum re-bake.
    if (next.amplitude !== undefined) this.amplitude = next.amplitude;

    let spectrumDirty = false;
    if (next.windDirectionDegrees !== undefined) { this.windDirectionDegrees = next.windDirectionDegrees; spectrumDirty = true; }
    if (next.windSpeed !== undefined) { this.windSpeed = next.windSpeed; spectrumDirty = true; }
    if (next.tileRepeats !== undefined) { this.tileRepeats = Math.max(1, next.tileRepeats); spectrumDirty = true; this.waterUniformsDirty = true; }

    if (spectrumDirty) {
      this.spectrumDirty = true;
    }

    if (next.material) {
      this.material = { ...this.material, ...next.material };
    }
    this.waterUniformsDirty = true;
  }

  dispose(): void {
    this.disposed = true;
    if (!this.gpu) return;
    this.gpu.h0Buffer.destroy();
    this.gpu.h0NegBuffer.destroy();
    this.gpu.htBuffer.destroy();
    this.gpu.pingPongBuffer.destroy();
    this.gpu.spectrumUniformBuffer.destroy();
    this.gpu.timeUniformBuffer.destroy();
    this.gpu.butterflyUniformBuffer.destroy();
    this.gpu.packUniformBuffer.destroy();
    this.gpu.waterUniformBuffer.destroy();
    this.gpu.fieldBuffer.destroy();
    this.gpu.vertexBuffer.destroy();
    this.gpu.indexBuffer.destroy();
    this.gpu.sceneCopy?.texture.destroy();
    this.gpu = null;
  }

  // ── Stage factories ─────────────────────────────────────────────────────

  private makeComputeStage(): WebGpuStage {
    return {
      name: 'ocean-fft',
      injectionPoint: 'pre-scene',
      execute: (ctx: WebGpuStageContext) => {
        if (this.disposed) return;
        this.ensureGpu(ctx.device);
        if (!this.gpu) return;

        const N = this.gridResolution;
        const groups = Math.ceil(N / WORKGROUP_SIZE);
        const meshVerts = N + 1;
        const packGroups = Math.ceil(meshVerts / WORKGROUP_SIZE);

        // Upload all per-frame uniforms BEFORE encoding so writeBuffer
        // ordering doesn't matter for the dispatches that follow.
        this.uploadAllPerFrameUniforms(ctx.timeSeconds);

        const encoder = ctx.encoder;

        // 1. Bake spectrum if dirty.
        if (this.spectrumDirty) {
          this.uploadSpectrumUniforms();
          const pass = encoder.beginComputePass({ label: 'ocean-spectrum-bake' });
          pass.setPipeline(this.gpu.bakePipeline);
          pass.setBindGroup(0, this.gpu.bakeBindGroup);
          pass.dispatchWorkgroups(groups, groups);
          pass.end();
          this.spectrumDirty = false;
        }

        // 2. Time-step spectrum → htBuffer.
        {
          const pass = encoder.beginComputePass({ label: 'ocean-time-step' });
          pass.setPipeline(this.gpu.timeStepPipeline);
          pass.setBindGroup(0, this.gpu.timeStepBindGroup);
          pass.dispatchWorkgroups(groups, groups);
          pass.end();
        }

        // 3. log2(N) horizontal + log2(N) vertical Stockham passes,
        // ping-ponging htBuffer ↔ pingPongBuffer.
        // Slot layout in butterflyUniformBuffer:
        //   slots 0..log2N-1     : horizontal passes
        //   slots log2N..2*log2N : vertical passes
        let srcIsA = true; // htBuffer is "A".
        const totalPasses = this.log2N * 2;
        for (let pi = 0; pi < totalPasses; pi += 1) {
          const slotOffset = pi * BUTTERFLY_SLOT_BYTES;
          const bg = srcIsA ? this.gpu.butterflyBindGroupAB : this.gpu.butterflyBindGroupBA;
          const pass = encoder.beginComputePass({ label: `ocean-butterfly-${pi}` });
          pass.setPipeline(this.gpu.butterflyPipeline);
          pass.setBindGroup(0, bg, [slotOffset]);
          pass.dispatchWorkgroups(groups, groups);
          pass.end();
          srcIsA = !srcIsA;
        }

        // 4. Pack final buffer → fieldBuffer.
        {
          const finalIsA = srcIsA; // after toggles, src* now points to the latest writes
          const packBg = finalIsA ? this.gpu.packBindGroupFromA : this.gpu.packBindGroupFromB;
          const pass = encoder.beginComputePass({ label: 'ocean-pack' });
          pass.setPipeline(this.gpu.packPipeline);
          pass.setBindGroup(0, packBg);
          pass.dispatchWorkgroups(packGroups, packGroups);
          pass.end();
        }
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

        this.ensureSceneCopy(ctx.device, sceneHdr);
        if (!this.gpu.sceneCopy) return;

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
            // When depthReadOnly is true WebGPU forbids load/store ops.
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
    const complexBufferBytes = spectrumCells * 2 * 4; // vec2f
    const fftPasses = this.log2N * 2;
    const butterflyBufferBytes = fftPasses * BUTTERFLY_SLOT_BYTES;

    // Buffers.
    const h0Buffer = device.createBuffer({ label: 'ocean-h0',     size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
    const h0NegBuffer = device.createBuffer({ label: 'ocean-h0-neg', size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
    const htBuffer = device.createBuffer({ label: 'ocean-ht',    size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
    const pingPongBuffer = device.createBuffer({ label: 'ocean-pingpong', size: complexBufferBytes, usage: GPUBufferUsage.STORAGE });
    const fieldBuffer = device.createBuffer({
      label: 'ocean-field',
      size: fieldCells * FIELD_FLOATS_PER_CELL * 4,
      usage: GPUBufferUsage.STORAGE,
    });

    const spectrumUniformBuffer = device.createBuffer({
      label: 'ocean-spectrum-uniform',
      size: SPECTRUM_UNIFORM_FLOAT_COUNT * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const timeUniformBuffer = device.createBuffer({
      label: 'ocean-time-uniform',
      size: TIME_UNIFORM_FLOAT_COUNT * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const butterflyUniformBuffer = device.createBuffer({
      label: 'ocean-butterfly-uniform',
      size: butterflyBufferBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const packUniformBuffer = device.createBuffer({
      label: 'ocean-pack-uniform',
      size: PACK_UNIFORM_FLOAT_COUNT * 4,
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

    // Pipelines.
    const bakeLayout = device.createBindGroupLayout({
      label: 'ocean-bake-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const bakePipeline = device.createComputePipeline({
      label: 'ocean-bake-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bakeLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'ocean-bake', code: OCEAN_SPECTRUM_BAKE_SHADER }),
        entryPoint: 'csMain',
      },
    });
    const bakeBindGroup = device.createBindGroup({
      label: 'ocean-bake-bg',
      layout: bakeLayout,
      entries: [
        { binding: 0, resource: { buffer: h0Buffer } },
        { binding: 1, resource: { buffer: h0NegBuffer } },
        { binding: 2, resource: { buffer: spectrumUniformBuffer } },
      ],
    });

    const timeStepLayout = device.createBindGroupLayout({
      label: 'ocean-timestep-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const timeStepPipeline = device.createComputePipeline({
      label: 'ocean-timestep-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [timeStepLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'ocean-timestep', code: OCEAN_TIME_STEP_SHADER }),
        entryPoint: 'csMain',
      },
    });
    const timeStepBindGroup = device.createBindGroup({
      label: 'ocean-timestep-bg',
      layout: timeStepLayout,
      entries: [
        { binding: 0, resource: { buffer: h0Buffer } },
        { binding: 1, resource: { buffer: h0NegBuffer } },
        { binding: 2, resource: { buffer: htBuffer } },
        { binding: 3, resource: { buffer: timeUniformBuffer } },
      ],
    });

    const butterflyLayout = device.createBindGroupLayout({
      label: 'ocean-butterfly-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'uniform',
            hasDynamicOffset: true,
            minBindingSize: 16, // 4 floats; the slot is larger but only the first 16 bytes are read
          },
        },
      ],
    });
    const butterflyPipeline = device.createComputePipeline({
      label: 'ocean-butterfly-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [butterflyLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'ocean-butterfly', code: OCEAN_BUTTERFLY_SHADER }),
        entryPoint: 'csMain',
      },
    });
    const butterflyBindGroupAB = device.createBindGroup({
      label: 'ocean-butterfly-bg-AB',
      layout: butterflyLayout,
      entries: [
        { binding: 0, resource: { buffer: htBuffer } },
        { binding: 1, resource: { buffer: pingPongBuffer } },
        { binding: 2, resource: { buffer: butterflyUniformBuffer, size: 16 } },
      ],
    });
    const butterflyBindGroupBA = device.createBindGroup({
      label: 'ocean-butterfly-bg-BA',
      layout: butterflyLayout,
      entries: [
        { binding: 0, resource: { buffer: pingPongBuffer } },
        { binding: 1, resource: { buffer: htBuffer } },
        { binding: 2, resource: { buffer: butterflyUniformBuffer, size: 16 } },
      ],
    });

    const packLayout = device.createBindGroupLayout({
      label: 'ocean-pack-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const packPipeline = device.createComputePipeline({
      label: 'ocean-pack-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [packLayout] }),
      compute: {
        module: device.createShaderModule({ label: 'ocean-pack', code: OCEAN_PACK_SHADER }),
        entryPoint: 'csMain',
      },
    });
    const packBindGroupFromA = device.createBindGroup({
      label: 'ocean-pack-bg-A',
      layout: packLayout,
      entries: [
        { binding: 0, resource: { buffer: htBuffer } },
        { binding: 1, resource: { buffer: fieldBuffer } },
        { binding: 2, resource: { buffer: packUniformBuffer } },
      ],
    });
    const packBindGroupFromB = device.createBindGroup({
      label: 'ocean-pack-bg-B',
      layout: packLayout,
      entries: [
        { binding: 0, resource: { buffer: pingPongBuffer } },
        { binding: 1, resource: { buffer: fieldBuffer } },
        { binding: 2, resource: { buffer: packUniformBuffer } },
      ],
    });

    // Render pipeline.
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
      bakePipeline, bakeBindGroup,
      timeStepPipeline, timeStepBindGroup,
      butterflyPipeline, butterflyBindGroupAB, butterflyBindGroupBA,
      packPipeline, packBindGroupFromA, packBindGroupFromB,
      renderPipeline, renderBindGroupLayout, renderBindGroup: null,
      cachedSceneTextureSize: null,
      h0Buffer, h0NegBuffer, htBuffer, pingPongBuffer,
      spectrumUniformBuffer, timeUniformBuffer, butterflyUniformBuffer, packUniformBuffer,
      waterUniformBuffer,
      fieldBuffer,
      vertexBuffer, indexBuffer, indexCount: planeIndices.length,
      sampler, sceneCopy: null, cachedFrameBuffer: null,
    };
  }

  // ── Per-frame uniform uploads ───────────────────────────────────────────

  private uploadAllPerFrameUniforms(timeSeconds: number): void {
    if (!this.gpu) return;
    const N = this.gridResolution;
    const spectrumSize = this.size / this.tileRepeats;

    // Time-step params.
    const t = new Float32Array(TIME_UNIFORM_FLOAT_COUNT);
    t[0] = N;
    t[1] = spectrumSize;
    t[2] = timeSeconds;
    t[3] = 0;
    this.gpu.device.queue.writeBuffer(this.gpu.timeUniformBuffer, 0, t);

    // Butterfly params: log2N horizontal then log2N vertical, packed into
    // dynamic-offset slots.
    const totalPasses = this.log2N * 2;
    const slotData = new Float32Array(BUTTERFLY_FLOATS_PER_SLOT);
    for (let pi = 0; pi < totalPasses; pi += 1) {
      const horizontalPass = pi < this.log2N;
      const passIndex = horizontalPass ? pi : pi - this.log2N;
      slotData[0] = N;
      slotData[1] = passIndex;
      slotData[2] = horizontalPass ? 0 : 1;
      slotData[3] = 1; // IFFT (positive twiddle sign)
      this.gpu.device.queue.writeBuffer(
        this.gpu.butterflyUniformBuffer,
        pi * BUTTERFLY_SLOT_BYTES,
        slotData,
      );
    }

    // Pack params.
    const cellSize = spectrumSize / N;
    const p = new Float32Array(PACK_UNIFORM_FLOAT_COUNT);
    p[0] = N;
    p[1] = N + 1;
    p[2] = 1.0 / (N * N);
    p[3] = cellSize;
    // Post-FFT linear gain. Phillips spectrum + 1/N² IFFT normalization
    // produces tiny raw heights; this large constant brings the user-
    // facing `amplitude` slider into a perceptual range where ~0.4
    // produces sub-metre wave heights at default wind.
    p[4] = this.amplitude * 1000.0;
    this.gpu.device.queue.writeBuffer(this.gpu.packUniformBuffer, 0, p);
  }

  private uploadSpectrumUniforms(): void {
    if (!this.gpu) return;
    const windRad = (this.windDirectionDegrees * Math.PI) / 180;
    const windDirX = Math.cos(windRad);
    const windDirZ = Math.sin(windRad);
    const spectrumSize = this.size / this.tileRepeats;
    // Phillips spectrum scale. Empirically tuned so the post-IFFT height
    // field has rms of roughly 1 m at typical wind speeds (8–12 m/s) and
    // size ≈ 200, with `amplitudeScale` (in pack params) acting as a
    // separate user-facing linear gain. Spectrum re-bake only triggers on
    // wind change, so this constant doesn't depend on user amplitude.
    const A = 4.0;
    const u = new Float32Array(SPECTRUM_UNIFORM_FLOAT_COUNT);
    u[0] = spectrumSize;
    u[1] = windDirX;
    u[2] = windDirZ;
    u[3] = Math.max(0.001, this.windSpeed);
    u[4] = A;
    u[5] = this.gridResolution;
    u[6] = this.seed;
    u[7] = 0.05; // small-wave cutoff (metres). Lower = finer ripples retained.
    this.gpu.device.queue.writeBuffer(this.gpu.spectrumUniformBuffer, 0, u);
  }

  private uploadWaterUniforms(): void {
    if (!this.gpu) return;
    const meshVerts = this.gridResolution + 1;
    const u = new Float32Array(WATER_UNIFORM_FLOAT_COUNT);
    u[0] = this.size;
    u[1] = this.size * 0.5;
    u[2] = this.heightY;
    u[3] = meshVerts;
    const m = this.material;
    u[4] = m.deepColor[0]; u[5] = m.deepColor[1]; u[6] = m.deepColor[2];
    u[7] = m.fresnelF0;
    u[8] = m.shallowColor[0]; u[9] = m.shallowColor[1]; u[10] = m.shallowColor[2];
    u[11] = m.reflectionStrength;
    u[12] = m.reflectionTint[0]; u[13] = m.reflectionTint[1]; u[14] = m.reflectionTint[2];
    u[15] = m.refractionStrength;
    u[16] = m.specularExponent;
    u[17] = m.specularIntensity;
    u[18] = this.tileRepeats;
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
    this.gpu.renderBindGroup = null;
  }
}
