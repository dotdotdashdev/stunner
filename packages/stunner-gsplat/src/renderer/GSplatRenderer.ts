import type { Camera } from '@dotdotdash/stunner-core/camera/Camera';
import type { WebGpuStage, WebGpuStageContext } from '@dotdotdash/stunner-core/renderer/post/WebGpuPostGraph';
import { loadSogFromUrl, type GSplatLoadResult } from '../sog/SogLoader';
import { disposeGSplatBuffers } from './GSplatBuffers';

/** A GPU-resident bitonic-sort pass: one fixed (j, k) network stage. */
type SortPass = {
  paramsBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
};

type GSplatRuntime = {
  device: GPUDevice;
  loadResult: GSplatLoadResult;
  sampler: GPUSampler;

  // One-time decode (SOG textures -> canonical world-space buffers).
  decodeParamsBuffer: GPUBuffer;
  scaleCodebookBuffer: GPUBuffer;
  sh0CodebookBuffer: GPUBuffer;
  decodePipeline: GPUComputePipeline;
  decodeBindGroup: GPUBindGroup;
  decoded: boolean;

  // Per-frame camera/viewport uniform, shared by the project and render
  // pipelines.
  frameUniformBuffer: GPUBuffer;
  frameUniformData: Float32Array;

  // Per-frame projection (3D covariance -> screen-space conic + clip pos +
  // depth sort key).
  projectPipeline: GPUComputePipeline;
  projectBindGroup: GPUBindGroup;
  conicBuffer: GPUBuffer;
  clipPosBuffer: GPUBuffer;
  depthKeysBuffer: GPUBuffer;
  sortedIndicesBuffer: GPUBuffer;
  paddedCount: number;

  // Per-frame back-to-front depth sort (GPU bitonic sort network, fixed set
  // of passes precomputed once from `paddedCount`).
  sortPipeline: GPUComputePipeline;
  sortPasses: SortPass[];

  // Render (screen-space conic Gaussian, indexed through the sorted order).
  renderPipeline: GPURenderPipeline;
  renderBindGroup: GPUBindGroup;

  targetTexture: GPUTexture | null;
  targetView: GPUTextureView | null;
  targetWidth: number;
  targetHeight: number;
  targetFormat: GPUTextureFormat | null;
};

/** Sentinel sort key (larger than any real view-space depth) used to push
 * culled/invalid/padding entries to the tail after a back-to-front sort. */
const HIDE_DEPTH_KEY = 3.4e38;

// Shared quaternion -> 3x3 rotation matrix helper, textually included in
// both the decode and project compute shader modules (WGSL has no #include,
// and these run as separate shader modules/pipelines).
const QUAT_TO_MAT3_WGSL = /* wgsl */ `
fn quatToMat3(q: vec4f) -> mat3x3f {
  let x = q.x; let y = q.y; let z = q.z; let w = q.w;
  let x2 = x + x; let y2 = y + y; let z2 = z + z;
  let xx = x * x2; let xy = x * y2; let xz = x * z2;
  let yy = y * y2; let yz = y * z2; let zz = z * z2;
  let wx = w * x2; let wy = w * y2; let wz = w * z2;
  return mat3x3f(
    vec3f(1.0 - (yy + zz), xy + wz, xz - wy),
    vec3f(xy - wz, 1.0 - (xx + zz), yz + wx),
    vec3f(xz + wy, yz - wx, 1.0 - (xx + yy)),
  );
}
`;

const GSPLAT_DECODE_SHADER = /* wgsl */ `
struct DecodeUniforms {
  mins: vec4f,
  maxs: vec4f,
  texWidth: u32,
  texHeight: u32,
  splatCount: u32,
  _pad: u32,
}

@group(0) @binding(0) var<uniform> decodeParams: DecodeUniforms;
@group(0) @binding(1) var meansLTex: texture_2d<f32>;
@group(0) @binding(2) var meansUTex: texture_2d<f32>;
@group(0) @binding(3) var quatTex: texture_2d<f32>;
@group(0) @binding(4) var scaleTex: texture_2d<f32>;
@group(0) @binding(5) var sh0Tex: texture_2d<f32>;
@group(0) @binding(6) var samp: sampler;
@group(0) @binding(7) var<storage, read> scaleCodebook: array<f32>;
@group(0) @binding(8) var<storage, read> sh0Codebook: array<f32>;
@group(0) @binding(9) var<storage, read_write> positions: array<vec4f>;
@group(0) @binding(10) var<storage, read_write> rotations: array<vec4f>;
@group(0) @binding(11) var<storage, read_write> scales: array<vec4f>;
@group(0) @binding(12) var<storage, read_write> colors: array<vec4f>;

fn sampleByte(tex: texture_2d<f32>, uv: vec2f) -> vec4f {
  return textureSampleLevel(tex, samp, uv, 0.0);
}

fn srgbToLinear(c: vec3f) -> vec3f {
  let cutoff = vec3f(0.04045);
  let lower = c / 12.92;
  let higher = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(higher, lower, c <= cutoff);
}

fn decodeMeans(sampleL: vec4f, sampleU: vec4f) -> vec3f {
  let low = sampleL.rgb;
  let high = sampleU.rgb;
  let quantized = vec3f(
    f32((u32(high.r * 255.0) << 8u) | u32(low.r * 255.0)),
    f32((u32(high.g * 255.0) << 8u) | u32(low.g * 255.0)),
    f32((u32(high.b * 255.0) << 8u) | u32(low.b * 255.0)),
  ) / 65535.0;
  let lerpValue = mix(decodeParams.mins.xyz, decodeParams.maxs.xyz, quantized);
  return sign(lerpValue) * (exp(abs(lerpValue)) - 1.0);
}

// SOG "smallest-three" quaternion decode (spec section 3.2). R,G,B store the
// three *kept* (w,x,y,z)-ordered components, quantized to [-sqrt(2)/2,
// +sqrt(2)/2]. A encodes which of the four components (w=0,x=1,y=2,z=3) was
// omitted (and is reconstructed via the unit-length constraint), as byte
// value 252 + mode.
fn decodeQuat(sample: vec4f) -> vec4f {
  let invSqrt2 = 0.70710678118654752440;
  let a = (sample.r - 0.5) * 2.0 * invSqrt2;
  let b = (sample.g - 0.5) * 2.0 * invSqrt2;
  let c = (sample.b - 0.5) * 2.0 * invSqrt2;
  let mode = u32(round(sample.a * 255.0)) - 252u;
  let d = sqrt(max(0.0, 1.0 - (a * a + b * b + c * c)));
  // Spec order is [w, x, y, z]; we return (x, y, z, w) to match this
  // module's vec4f(x, y, z, w) quaternion convention used by quatToMat3.
  if (mode == 0u) {
    return vec4f(a, b, c, d); // omitted = w
  } else if (mode == 1u) {
    return vec4f(d, b, c, a); // omitted = x
  } else if (mode == 2u) {
    return vec4f(b, d, c, a); // omitted = y
  }
  return vec4f(b, c, d, a); // omitted = z
}

fn decodeScale(sample: vec4f) -> vec3f {
  // Scales are anisotropic: the R/G/B channels each carry an independent
  // per-axis log-scale index into the shared codebook.
  let indexX = min(255u, u32(sample.r * 255.0));
  let indexY = min(255u, u32(sample.g * 255.0));
  let indexZ = min(255u, u32(sample.b * 255.0));
  return vec3f(exp(scaleCodebook[indexX]), exp(scaleCodebook[indexY]), exp(scaleCodebook[indexZ]));
}

fn decodeSh0(sample: vec4f) -> vec4f {
  let rIndex = min(255u, u32(sample.r * 255.0));
  let gIndex = min(255u, u32(sample.g * 255.0));
  let bIndex = min(255u, u32(sample.b * 255.0));
  let aIndex = min(255u, u32(sample.a * 255.0));
  // The SOG spec (section 3.4) defines this DC coefficient as producing a
  // GAMMA-space color. The rest of this renderer's scene-hdr pipeline is
  // linear-light (base color textures are sampled through -srgb formats,
  // which hardware-decode sRGB to linear before shading), so writing the
  // gamma-space color straight into colors/scene-hdr double-encodes it
  // once the composite/color-grading pass tonemaps and re-applies the
  // display gamma -- producing the blown-out, oversaturated, warm-shifted
  // colors seen without this conversion. Convert to linear here so the
  // decoded color matches every other linear-space input to that pipeline.
  let gammaColor = vec3f(
    0.5 + sh0Codebook[rIndex] * 0.28209479177387814,
    0.5 + sh0Codebook[gIndex] * 0.28209479177387814,
    0.5 + sh0Codebook[bIndex] * 0.28209479177387814,
  );
  let color = srgbToLinear(clamp(gammaColor, vec3f(0.0), vec3f(1.0)));
  let alpha = clamp(f32(aIndex) / 255.0, 0.0, 1.0);
  return vec4f(color, alpha);
}

@compute @workgroup_size(64)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let index = globalId.x;
  if (index >= decodeParams.splatCount) {
    return;
  }
  let texWidth = max(1u, decodeParams.texWidth);
  let texHeight = max(1u, decodeParams.texHeight);
  let texX = index % texWidth;
  let texY = index / texWidth;
  let uv = vec2f((f32(texX) + 0.5) / f32(texWidth), (f32(texY) + 0.5) / f32(texHeight));

  let meansL = sampleByte(meansLTex, uv);
  let meansU = sampleByte(meansUTex, uv);
  let quatSample = sampleByte(quatTex, uv);
  let scaleSample = sampleByte(scaleTex, uv);
  let sh0Sample = sampleByte(sh0Tex, uv);

  positions[index] = vec4f(decodeMeans(meansL, meansU), 1.0);
  rotations[index] = decodeQuat(quatSample);
  scales[index] = vec4f(decodeScale(scaleSample), 1.0);
  colors[index] = decodeSh0(sh0Sample);
}
`;

// Shared per-frame uniform layout for both the project (compute) and render
// (vertex) pipelines. Field order/size must match `updateFrameUniforms()`
// below exactly (std140-ish packing: two mat4x4f, four f32, four u32, then
// one vec4f = 176 bytes total).
const FRAME_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewMatrix: mat4x4f,
  projectionMatrix: mat4x4f,
  viewportWidth: f32,
  viewportHeight: f32,
  focalPx: f32,
  nearClip: f32,
  splatCount: u32,
  paddedCount: u32,
  _pad0: u32,
  _pad1: u32,
  // Caller-supplied corrective rotation (x, y, z, w quaternion) applied to
  // every splat's position and orientation before projection. Defaults to
  // the identity quaternion (0, 0, 0, 1); intentionally *not* baked into
  // the SOG decode step, since it corrects for a specific asset's capture
  // orientation rather than anything about the SOG format itself -- callers
  // (e.g. a demo example) supply the value that matches their asset.
  modelQuat: vec4f,
}
`;

// Projects each splat's 3D covariance (rotation + anisotropic scale) into a
// 2D screen-space covariance via the standard EWA splatting Jacobian
// approximation (Zwicker et al. 2001 / Kerbl et al. 2023 "3D Gaussian
// Splatting"), producing a conic (inverse 2D covariance) used by the
// fragment shader to evaluate a true elliptical Gaussian, plus a clip-space
// center and pixel-space bounding radius used by the vertex shader to build
// an axis-aligned screen-space quad (no per-splat geometry rotation is
// needed -- the conic in the fragment shader entirely captures the
// ellipse's orientation and elongation). Also writes each splat's
// view-space depth as a back-to-front sort key (see the bitonic sort
// shader below), and resets the sorted-index buffer to identity so this
// frame's sort starts from a clean permutation.
const GSPLAT_PROJECT_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
${QUAT_TO_MAT3_WGSL}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> positions: array<vec4f>;
@group(0) @binding(2) var<storage, read> scales: array<vec4f>;
@group(0) @binding(3) var<storage, read> rotations: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> conicOut: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> clipPosOut: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> depthKeysOut: array<f32>;
@group(0) @binding(7) var<storage, read_write> sortedIndicesOut: array<u32>;

const HIDE_DEPTH_KEY: f32 = 3.4e38;

fn hide(index: u32) {
  depthKeysOut[index] = HIDE_DEPTH_KEY;
  conicOut[index] = vec4f(0.0, 0.0, 0.0, 0.0);
  clipPosOut[index] = vec4f(0.0, 0.0, -2.0, 1.0);
}

@compute @workgroup_size(64)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let index = globalId.x;
  if (index >= frame.splatCount) {
    return;
  }
  sortedIndicesOut[index] = index;

  let modelRot = quatToMat3(frame.modelQuat);
  let center = modelRot * positions[index].xyz;
  let viewPos4 = frame.viewMatrix * vec4f(center, 1.0);
  let viewPos = viewPos4.xyz;
  let clip = frame.projectionMatrix * viewPos4;

  if (viewPos.z >= -frame.nearClip || clip.w <= 1e-4) {
    hide(index);
    return;
  }
  depthKeysOut[index] = viewPos.z;

  // 3D world-space covariance: Sigma = R * diag(s^2) * R^T. Build it via
  // M = R * diag(s) (columns scaled by each axis's sigma) so Sigma = M*M^T.
  // rot folds in the model-space corrective rotation ahead of each
  // splat's own decoded orientation.
  let s = scales[index].xyz;
  let rot = modelRot * quatToMat3(rotations[index]);
  let m0 = rot[0] * s.x;
  let m1 = rot[1] * s.y;
  let m2 = rot[2] * s.z;
  let sigma00 = m0.x * m0.x + m1.x * m1.x + m2.x * m2.x;
  let sigma01 = m0.x * m0.y + m1.x * m1.y + m2.x * m2.y;
  let sigma02 = m0.x * m0.z + m1.x * m1.z + m2.x * m2.z;
  let sigma11 = m0.y * m0.y + m1.y * m1.y + m2.y * m2.y;
  let sigma12 = m0.y * m0.z + m1.y * m1.z + m2.y * m2.z;
  let sigma22 = m0.z * m0.z + m1.z * m1.z + m2.z * m2.z;

  // Transform to view space: Sigma_cam = Wr * Sigma * Wr^T, where Wr is the
  // view matrix's rotational (upper-left 3x3) part.
  let wr = mat3x3f(frame.viewMatrix[0].xyz, frame.viewMatrix[1].xyz, frame.viewMatrix[2].xyz);
  let sigma = mat3x3f(
    vec3f(sigma00, sigma01, sigma02),
    vec3f(sigma01, sigma11, sigma12),
    vec3f(sigma02, sigma12, sigma22),
  );
  let sigmaCam = wr * sigma * transpose(wr);

  // EWA splatting Jacobian of the perspective projection at this view-space
  // position, mapping view-space deltas to pixel-space deltas. Derived from
  // this renderer's exact projection-matrix convention (w_clip = -view.z;
  // pixel.y uses a top-left-origin Y-flip, matching the rest of the WebGPU
  // post-processing pipeline's UV convention).
  let invZ = 1.0 / viewPos.z;
  let invZ2 = invZ * invZ;
  let f = frame.focalPx;
  let j0 = vec3f(-f * invZ, 0.0, f * viewPos.x * invZ2);
  let j1 = vec3f(0.0, f * invZ, -f * viewPos.y * invZ2);

  let row0 = vec3f(dot(j0, sigmaCam[0]), dot(j0, sigmaCam[1]), dot(j0, sigmaCam[2]));
  let row1 = vec3f(dot(j1, sigmaCam[0]), dot(j1, sigmaCam[1]), dot(j1, sigmaCam[2]));
  // +0.3 px^2 low-pass dilation (standard practice) avoids degenerate,
  // aliased near-zero-area Gaussians for extremely thin splats.
  let covXX = dot(row0, j0) + 0.3;
  let covXY = dot(row0, j1);
  let covYY = dot(row1, j1) + 0.3;

  let det = covXX * covYY - covXY * covXY;
  if (det <= 0.0) {
    hide(index);
    return;
  }
  let invDet = 1.0 / det;
  let conicA = covYY * invDet;
  let conicB = -covXY * invDet;
  let conicC = covXX * invDet;

  let mid = 0.5 * (covXX + covYY);
  let discriminant = max(0.1, mid * mid - det);
  let lambda1 = mid + sqrt(discriminant);
  let lambda2 = mid - sqrt(discriminant);
  let radiusPx = ceil(3.0 * sqrt(max(lambda1, lambda2)));

  conicOut[index] = vec4f(conicA, conicB, conicC, radiusPx);
  clipPosOut[index] = clip;
}
`;

// Standard GPU bitonic sort network stage: one (j, k) comparator pass over
// the (depthKey, splatIndex) pairs. The full per-frame sort issues one
// dispatch per precomputed (j, k) pair (see `buildBitonicPasses` below);
// consecutive dispatches within a single WebGPU compute pass are guaranteed
// to observe each other's storage-buffer writes, so no additional
// synchronization is required between passes.
const GSPLAT_SORT_SHADER = /* wgsl */ `
struct SortParams {
  j: u32,
  k: u32,
  count: u32,
  _pad: u32,
}

@group(0) @binding(0) var<uniform> params: SortParams;
@group(0) @binding(1) var<storage, read_write> keys: array<f32>;
@group(0) @binding(2) var<storage, read_write> indices: array<u32>;

@compute @workgroup_size(256)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let i = globalId.x;
  if (i >= params.count) {
    return;
  }
  let ixj = i ^ params.j;
  if (ixj <= i || ixj >= params.count) {
    return;
  }
  let ascending = (i & params.k) == 0u;
  let ki = keys[i];
  let kj = keys[ixj];
  var doSwap = false;
  if (ascending) {
    doSwap = ki > kj;
  } else {
    doSwap = ki < kj;
  }
  if (doSwap) {
    keys[i] = kj;
    keys[ixj] = ki;
    let tmpIndex = indices[i];
    indices[i] = indices[ixj];
    indices[ixj] = tmpIndex;
  }
}
`;

// Renders each splat as an axis-aligned screen-space quad, sized to its
// projected bounding radius; the fragment shader evaluates the true
// elliptical Gaussian via the conic (inverse 2D covariance) computed by the
// project pass, so no per-splat quad rotation is needed here. Instances are
// read back-to-front through `sortedIndices` (populated by the bitonic
// sort) for correct alpha-blended compositing.
const GSPLAT_RENDER_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> colors: array<vec4f>;
@group(0) @binding(2) var<storage, read> conicIn: array<vec4f>;
@group(0) @binding(3) var<storage, read> clipPosIn: array<vec4f>;
@group(0) @binding(4) var<storage, read> sortedIndicesIn: array<u32>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  @location(1) conic: vec3f,
  @location(2) localOffsetPx: vec2f,
}

@vertex fn vsMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> VertexOutput {
  let quad = array<vec2f, 6>(
    vec2f(-1.0, -1.0),
    vec2f(1.0, -1.0),
    vec2f(-1.0, 1.0),
    vec2f(1.0, -1.0),
    vec2f(1.0, 1.0),
    vec2f(-1.0, 1.0),
  );
  let splatIndex = sortedIndicesIn[instanceIndex];
  let clip = clipPosIn[splatIndex];
  let conicData = conicIn[splatIndex];
  let radiusPx = conicData.w;
  let offsetPx = quad[vertexIndex] * radiusPx;
  let halfWidth = max(1.0, frame.viewportWidth * 0.5);
  let halfHeight = max(1.0, frame.viewportHeight * 0.5);
  // Pixel-space offset -> NDC offset (Y flipped: NDC +Y is up, pixel +Y is
  // down, matching the project pass's pixel-space Jacobian convention).
  let ndcOffset = vec2f(offsetPx.x / halfWidth, -offsetPx.y / halfHeight);
  let outPos = vec4f(clip.x + ndcOffset.x * clip.w, clip.y + ndcOffset.y * clip.w, clip.z, clip.w);
  let color = colors[splatIndex];
  return VertexOutput(outPos, color, conicData.xyz, offsetPx);
}

@fragment fn fsMain(in: VertexOutput) -> @location(0) vec4f {
  let d = in.localOffsetPx;
  // Evaluate the true elliptical Gaussian via the conic (inverse 2D
  // covariance): power = -0.5 * d^T * conic * d.
  let power = -0.5 * (in.conic.x * d.x * d.x + 2.0 * in.conic.y * d.x * d.y + in.conic.z * d.y * d.y);
  if (power > 0.0) {
    discard;
  }
  let gaussianAlpha = exp(power);
  let opacity = clamp(in.color.a, 0.0, 1.0);
  let alpha = clamp(opacity * gaussianAlpha, 0.0, 1.0);
  if (alpha < (1.0 / 255.0)) {
    discard;
  }
  return vec4f(in.color.rgb * alpha, alpha);
}
`;

/** Smallest power of two >= `value` (minimum 2, so the bitonic network is
 * always well-defined even for tiny splat counts). */
function nextPowerOfTwo(value: number): number {
  let result = 2;
  while (result < value) {
    result *= 2;
  }
  return result;
}

/** Precompute the full (j, k) comparator schedule for a bitonic sort over
 * `count` elements (count must be a power of two). */
function buildBitonicPassSchedule(count: number): Array<{ j: number; k: number }> {
  const passes: Array<{ j: number; k: number }> = [];
  for (let k = 2; k <= count; k *= 2) {
    for (let j = Math.floor(k / 2); j > 0; j = Math.floor(j / 2)) {
      passes.push({ j, k });
    }
  }
  return passes;
}

export type GSplatWebGpuStage = WebGpuStage & {
  /** Destroys every GPU resource this stage owns, including the decoded
   * SOG asset's textures/buffers. Safe to call multiple times. */
  dispose: () => void;
  /**
   * Replace the corrective/animation rotation (x, y, z, w quaternion)
   * applied to every splat's position and orientation before projection.
   * Safe to call every frame (e.g. from a host's `beforeFrame` hook to
   * animate a slow yaw spin) -- the rotation math itself (accumulating an
   * angle over time, combining it with any static corrective rotation,
   * etc.) is the caller's responsibility; this stage only ever applies
   * whatever quaternion it was last given.
   */
  setModelRotation: (quat: readonly [number, number, number, number]) => void;
};

export function createGSplatWebGpuStage(
  sourceOrLoadResult: string | GSplatLoadResult,
  options: {
    camera?: Camera;
    name?: string;
    /**
     * Corrective rotation (x, y, z, w quaternion) applied to every splat's
     * position and orientation before projection. Defaults to identity.
     * Use this to fix a specific asset's capture orientation (e.g. a SOG
     * export that came in "upside down" relative to the scene) -- it is
     * intentionally a per-call option rather than baked into the SOG
     * decode step, since it corrects for the asset, not the format.
     */
    modelRotation?: readonly [number, number, number, number];
  },
): GSplatWebGpuStage {
  let runtime: GSplatRuntime | null = null;
  let loadPromise: Promise<void> | null = null;
  let loadError: string | null = null;
  let modelRotation: readonly [number, number, number, number] = options.modelRotation ?? [0, 0, 0, 1];

  const ensureRuntime = async (device: GPUDevice) => {
    if (runtime || loadError || loadPromise) {
      if (loadPromise) {
        await loadPromise;
      }
      return;
    }

    loadPromise = (async () => {
      const loadResult = typeof sourceOrLoadResult === 'string'
        ? await loadSogFromUrl(sourceOrLoadResult, device)
        : sourceOrLoadResult;
      const numSplats = loadResult.buffers.numSplats;
      const paddedCount = nextPowerOfTwo(Math.max(2, numSplats));

      const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });

      // --- Decode (one-time) ---
      const decodeParamsBuffer = device.createBuffer({
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const scaleCodebookBuffer = device.createBuffer({
        size: 256 * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const sh0CodebookBuffer = device.createBuffer({
        size: 256 * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const decodeBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '2d' } },
          { binding: 6, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
          { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 10, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 11, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 12, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const decodeModule = device.createShaderModule({ code: GSPLAT_DECODE_SHADER });
      const decodePipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [decodeBindGroupLayout] }),
        compute: { module: decodeModule, entryPoint: 'csMain' },
      });
      const decodeBindGroup = device.createBindGroup({
        layout: decodeBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: decodeParamsBuffer } },
          { binding: 1, resource: loadResult.textures.meansL.createView() },
          { binding: 2, resource: loadResult.textures.meansU.createView() },
          { binding: 3, resource: loadResult.textures.quats.createView() },
          { binding: 4, resource: loadResult.textures.scales.createView() },
          { binding: 5, resource: loadResult.textures.sh0.createView() },
          { binding: 6, resource: sampler },
          { binding: 7, resource: { buffer: scaleCodebookBuffer } },
          { binding: 8, resource: { buffer: sh0CodebookBuffer } },
          { binding: 9, resource: { buffer: loadResult.buffers.positionsBuffer } },
          { binding: 10, resource: { buffer: loadResult.buffers.rotationsBuffer } },
          { binding: 11, resource: { buffer: loadResult.buffers.scalesBuffer } },
          { binding: 12, resource: { buffer: loadResult.buffers.colorsBuffer } },
        ],
      });

      device.queue.writeBuffer(scaleCodebookBuffer, 0, new Float32Array(loadResult.meta.scales.codebook));
      device.queue.writeBuffer(sh0CodebookBuffer, 0, new Float32Array(loadResult.meta.sh0.codebook));
      device.queue.writeBuffer(decodeParamsBuffer, 0, new Float32Array([
        loadResult.meta.means.mins[0], loadResult.meta.means.mins[1], loadResult.meta.means.mins[2], 0,
        loadResult.meta.means.maxs[0], loadResult.meta.means.maxs[1], loadResult.meta.means.maxs[2], 0,
      ]));
      // `texWidth`/`texHeight`/`splatCount` are declared `u32` in the WGSL
      // struct, so they must be written as actual 32-bit integers, not
      // folded into the preceding Float32Array (which would store the
      // IEEE-754 bit pattern of e.g. `522.0` instead of the integer `522`).
      device.queue.writeBuffer(decodeParamsBuffer, 32, new Uint32Array([
        loadResult.width, loadResult.height, numSplats, 0,
      ]));

      // --- Per-frame shared uniform (view/projection/viewport/counts/model
      // rotation) ---
      const frameUniformBuffer = device.createBuffer({
        size: 176,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const frameUniformData = new Float32Array(32);

      // --- Project (per frame) ---
      const conicBuffer = device.createBuffer({
        size: paddedCount * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const clipPosBuffer = device.createBuffer({
        size: paddedCount * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const depthKeysBuffer = device.createBuffer({
        size: paddedCount * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const sortedIndicesBuffer = device.createBuffer({
        size: paddedCount * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      // Initialize the full (padded) range once: padding entries (index >=
      // numSplats) get the "hide" sentinel key and are never touched again
      // (the project pass only writes index < splatCount), so after every
      // per-frame sort they always end up in the tail past the first
      // `numSplats` slots -- exactly the ones actually drawn.
      const initialKeys = new Float32Array(paddedCount).fill(HIDE_DEPTH_KEY);
      device.queue.writeBuffer(depthKeysBuffer, 0, initialKeys);
      const initialIndices = new Uint32Array(paddedCount);
      for (let i = 0; i < paddedCount; i += 1) {
        initialIndices[i] = i;
      }
      device.queue.writeBuffer(sortedIndicesBuffer, 0, initialIndices);

      const projectBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const projectModule = device.createShaderModule({ code: GSPLAT_PROJECT_SHADER });
      const projectPipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [projectBindGroupLayout] }),
        compute: { module: projectModule, entryPoint: 'csMain' },
      });
      const projectBindGroup = device.createBindGroup({
        layout: projectBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniformBuffer } },
          { binding: 1, resource: { buffer: loadResult.buffers.positionsBuffer } },
          { binding: 2, resource: { buffer: loadResult.buffers.scalesBuffer } },
          { binding: 3, resource: { buffer: loadResult.buffers.rotationsBuffer } },
          { binding: 4, resource: { buffer: conicBuffer } },
          { binding: 5, resource: { buffer: clipPosBuffer } },
          { binding: 6, resource: { buffer: depthKeysBuffer } },
          { binding: 7, resource: { buffer: sortedIndicesBuffer } },
        ],
      });

      // --- Sort (per frame): precompute the full bitonic pass schedule and
      // its bind groups once; each pass gets its own tiny, write-once
      // uniform buffer (avoids any read-after-write hazard from repeatedly
      // rewriting a single shared params buffer before the encoder submits,
      // since `queue.writeBuffer` calls do not interleave with compute
      // dispatches recorded into the same not-yet-submitted encoder). ---
      const sortBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const sortModule = device.createShaderModule({ code: GSPLAT_SORT_SHADER });
      const sortPipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [sortBindGroupLayout] }),
        compute: { module: sortModule, entryPoint: 'csMain' },
      });
      const sortPasses: SortPass[] = buildBitonicPassSchedule(paddedCount).map(({ j, k }) => {
        const paramsBuffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(paramsBuffer, 0, new Uint32Array([j, k, paddedCount, 0]));
        const bindGroup = device.createBindGroup({
          layout: sortBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: paramsBuffer } },
            { binding: 1, resource: { buffer: depthKeysBuffer } },
            { binding: 2, resource: { buffer: sortedIndicesBuffer } },
          ],
        });
        return { paramsBuffer, bindGroup };
      });

      // --- Render ---
      const renderModule = device.createShaderModule({ code: GSPLAT_RENDER_SHADER });
      const renderBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });
      const renderPipeline = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [renderBindGroupLayout] }),
        vertex: { module: renderModule, entryPoint: 'vsMain' },
        fragment: {
          module: renderModule,
          entryPoint: 'fsMain',
          // The fragment shader outputs *premultiplied* color
          // (color.rgb * alpha, alpha), so the color blend factor must be
          // `one`, not `src-alpha` -- using `src-alpha` here double-weights
          // every layer's contribution by alpha (result = alpha^2 * color +
          // (1-alpha) * dst instead of the correct alpha * color + (1-alpha)
          // * dst for premultiplied "over" blending). That under-weights
          // every splat's contribution, requires far more overlapping
          // layers to reach full opacity, and lets background bleed through
          // as a persistent haze -- part of what made colors look "off".
          targets: [{ format: 'rgba16float', blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } }, writeMask: GPUColorWrite.ALL }],
        },
        primitive: { topology: 'triangle-list' },
      });
      const renderBindGroup = device.createBindGroup({
        layout: renderBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniformBuffer } },
          { binding: 1, resource: { buffer: loadResult.buffers.colorsBuffer } },
          { binding: 2, resource: { buffer: conicBuffer } },
          { binding: 3, resource: { buffer: clipPosBuffer } },
          { binding: 4, resource: { buffer: sortedIndicesBuffer } },
        ],
      });

      runtime = {
        device,
        loadResult,
        sampler,
        decodeParamsBuffer,
        scaleCodebookBuffer,
        sh0CodebookBuffer,
        decodePipeline,
        decodeBindGroup,
        decoded: false,
        frameUniformBuffer,
        frameUniformData,
        projectPipeline,
        projectBindGroup,
        conicBuffer,
        clipPosBuffer,
        depthKeysBuffer,
        sortedIndicesBuffer,
        paddedCount,
        sortPipeline,
        sortPasses,
        renderPipeline,
        renderBindGroup,
        targetTexture: null,
        targetView: null,
        targetWidth: 0,
        targetHeight: 0,
        targetFormat: null,
      };
    })().catch((error: unknown) => {
      loadError = error instanceof Error ? error.message : 'GSplat load failed.';
      console.warn('GSplat stage failed to initialize.', error);
    });
    await loadPromise;
  };

  const updateFrameUniforms = (runtimeState: GSplatRuntime, viewportWidth: number, viewportHeight: number): void => {
    const camera = options.camera;
    const data = runtimeState.frameUniformData;
    if (camera) {
      data.set(camera.getViewMatrix(), 0);
      data.set(camera.getProjectionMatrix(), 16);
    }
    runtimeState.device.queue.writeBuffer(runtimeState.frameUniformBuffer, 0, data as unknown as ArrayBufferView<ArrayBuffer>);

    const fovYRadians = camera ? camera.getFovYRadians() : Math.PI / 3;
    const nearClip = camera ? camera.getNear() : 0.1;
    const focalPx = (viewportHeight * 0.5) / Math.max(1e-6, Math.tan(fovYRadians * 0.5));
    runtimeState.device.queue.writeBuffer(
      runtimeState.frameUniformBuffer,
      128,
      new Float32Array([viewportWidth, viewportHeight, focalPx, nearClip]),
    );
    runtimeState.device.queue.writeBuffer(
      runtimeState.frameUniformBuffer,
      144,
      new Uint32Array([runtimeState.loadResult.buffers.numSplats, runtimeState.paddedCount, 0, 0]),
    );
    runtimeState.device.queue.writeBuffer(
      runtimeState.frameUniformBuffer,
      160,
      new Float32Array([modelRotation[0], modelRotation[1], modelRotation[2], modelRotation[3]]),
    );
  };

  const ensureRenderTarget = (runtimeState: GSplatRuntime, sceneHdr: { texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat }) => {
    const width = sceneHdr.texture.width;
    const height = sceneHdr.texture.height;
    const format = sceneHdr.format;
    if (
      runtimeState.targetTexture
      && runtimeState.targetWidth === width
      && runtimeState.targetHeight === height
      && runtimeState.targetFormat === format
    ) {
      return;
    }

    runtimeState.targetTexture?.destroy();
    runtimeState.targetTexture = runtimeState.device.createTexture({
      label: 'gsplat-stage-target',
      size: { width, height, depthOrArrayLayers: 1 },
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    runtimeState.targetView = runtimeState.targetTexture.createView();
    runtimeState.targetWidth = width;
    runtimeState.targetHeight = height;
    runtimeState.targetFormat = format;
  };

  const disposeRuntime = (): void => {
    if (!runtime) {
      return;
    }
    const rt = runtime;
    disposeGSplatRuntime(rt.loadResult);
    rt.decodeParamsBuffer.destroy();
    rt.scaleCodebookBuffer.destroy();
    rt.sh0CodebookBuffer.destroy();
    rt.frameUniformBuffer.destroy();
    rt.conicBuffer.destroy();
    rt.clipPosBuffer.destroy();
    rt.depthKeysBuffer.destroy();
    rt.sortedIndicesBuffer.destroy();
    for (const pass of rt.sortPasses) {
      pass.paramsBuffer.destroy();
    }
    rt.targetTexture?.destroy();
    runtime = null;
    loadPromise = null;
    loadError = null;
  };

  return {
    name: options.name ?? 'gsplat',
    // Must run at `pre-post` (immediately after the scene prepass), not
    // `pre-composite`. The AO/bloom/DOF/motion-blur chain reads `scene-hdr`
    // well before `pre-composite` runs and its output (not `scene-hdr`
    // directly) feeds the final composite, so writing to `scene-hdr` any
    // later never reaches the screen.
    injectionPoint: 'pre-post',
    reads: [{ name: 'scene-hdr', kind: 'texture-handle', required: true }, { name: 'scene-depth', kind: 'texture-handle', required: true }],
    writes: [{ name: 'scene-hdr', kind: 'texture-handle', required: true }],
    execute: (context: WebGpuStageContext) => {
      if (!runtime) {
        if (!loadPromise && !loadError) {
          void ensureRuntime(context.device);
        }
        return;
      }
      const sceneHdr = context.resources.get<{ texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat }>('scene-hdr');
      if (!sceneHdr) {
        return;
      }
      ensureRenderTarget(runtime, sceneHdr);
      updateFrameUniforms(runtime, context.width, context.height);

      const numSplats = runtime.loadResult.buffers.numSplats;
      const computePass = context.encoder.beginComputePass({ label: 'gsplat-compute' });

      // Decode the SOG textures into canonical world-space buffers exactly
      // once; the result never changes across frames, unlike the
      // camera-dependent projection below.
      if (!runtime.decoded) {
        computePass.setPipeline(runtime.decodePipeline);
        computePass.setBindGroup(0, runtime.decodeBindGroup);
        computePass.dispatchWorkgroups(Math.ceil(numSplats / 64));
        runtime.decoded = true;
      }

      computePass.setPipeline(runtime.projectPipeline);
      computePass.setBindGroup(0, runtime.projectBindGroup);
      computePass.dispatchWorkgroups(Math.ceil(numSplats / 64));

      const sortWorkgroups = Math.ceil(runtime.paddedCount / 256);
      computePass.setPipeline(runtime.sortPipeline);
      for (const pass of runtime.sortPasses) {
        computePass.setBindGroup(0, pass.bindGroup);
        computePass.dispatchWorkgroups(sortWorkgroups);
      }
      computePass.end();

      const renderPass = context.encoder.beginRenderPass({
        label: 'gsplat-render',
        colorAttachments: [{
          view: runtime.targetView!,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
        }],
      });
      renderPass.setPipeline(runtime.renderPipeline);
      renderPass.setBindGroup(0, runtime.renderBindGroup);
      renderPass.draw(6, numSplats);
      renderPass.end();

      context.encoder.copyTextureToTexture(
        { texture: runtime.targetTexture! },
        { texture: sceneHdr.texture },
        { width: sceneHdr.texture.width, height: sceneHdr.texture.height, depthOrArrayLayers: 1 },
      );
    },
    dispose: disposeRuntime,
    setModelRotation: (quat) => {
      modelRotation = quat;
    },
  };
}

export function disposeGSplatRuntime(loadResult: GSplatLoadResult): void {
  disposeGSplatBuffers(loadResult.buffers);
  loadResult.textures.meansL.destroy();
  loadResult.textures.meansU.destroy();
  loadResult.textures.quats.destroy();
  loadResult.textures.scales.destroy();
  loadResult.textures.sh0.destroy();
}
