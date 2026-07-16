import type { Camera } from '@dotdotdash/stunner-core/camera/Camera';
import type { WebGpuStage, WebGpuStageContext } from '@dotdotdash/stunner-core/renderer/post/WebGpuPostGraph';
import { loadSogFromUrl, type GSplatLoadResult } from '../sog/SogLoader';
import { loadPlyFromUrl, type GSplatRawLoadResult } from '../ply/PlyLoader';
import { disposeGSplatBuffers } from './GSplatBuffers';

/** Either a SOG asset (texture-encoded, needs the one-time GPU decode pass
 * below) or a "raw" asset (e.g. a parsed PLY file) whose per-splat
 * attributes are already in canonical world-space form. */
type GSplatSource = GSplatLoadResult | GSplatRawLoadResult;

/** Number of depth buckets used by the back-to-front counting sort (see the
 * module doc comment above the sort shaders below). A power of two so the
 * Hillis-Steele prefix scan has a clean, fixed pass count
 * (`log2(BUCKET_COUNT)`); 65536 gives 16-bit depth precision, matching the
 * sort-key precision used by common real-time Gaussian splat viewers. */
const BUCKET_COUNT = 65536;

/** One fixed-offset step of the Hillis-Steele prefix scan over the bucket
 * counts, ping-ponging between two GPU buffers. */
type ScanStep = {
  paramsBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
};

type GSplatRuntime = {
  device: GPUDevice;
  loadResult: GSplatSource;
  sampler: GPUSampler;

  // One-time decode (SOG textures -> canonical world-space buffers). Null
  // for raw sources (e.g. a parsed PLY asset), which need no GPU decode
  // step -- their buffers are already in canonical form.
  decodeParamsBuffer: GPUBuffer | null;
  scaleCodebookBuffer: GPUBuffer | null;
  sh0CodebookBuffer: GPUBuffer | null;
  decodePipeline: GPUComputePipeline | null;
  decodeBindGroup: GPUBindGroup | null;
  decoded: boolean;

  // Per-frame camera/viewport uniform, shared by the project and render
  // pipelines.
  frameUniformBuffer: GPUBuffer;
  frameUniformData: Float32Array;

  // Per-frame projection (3D covariance -> screen-space conic + clip pos +
  // per-splat depth).
  projectPipeline: GPUComputePipeline;
  projectBindGroup: GPUBindGroup;
  conicBuffer: GPUBuffer;
  clipPosBuffer: GPUBuffer;
  depthBuffer: GPUBuffer;
  depthRangeBuffer: GPUBuffer;

  // Per-frame back-to-front depth sort via GPU counting sort: bucketize by
  // depth, prefix-scan the per-bucket counts into starting offsets, then
  // place each splat into its claimed slot. See the shader doc comment
  // below for the full algorithm description.
  clearPipeline: GPUComputePipeline;
  clearBindGroup: GPUBindGroup;
  clearParamsBuffer: GPUBuffer;
  bucketizePipeline: GPUComputePipeline;
  bucketizeBindGroup: GPUBindGroup;
  bucketizeParamsBuffer: GPUBuffer;
  bucketCountsBuffer: GPUBuffer;
  bucketIndexBuffer: GPUBuffer;
  scanShiftPipeline: GPUComputePipeline;
  scanShiftBindGroup: GPUBindGroup;
  scanShiftParamsBuffer: GPUBuffer;
  scanStepPipeline: GPUComputePipeline;
  scanSteps: ScanStep[];
  scanBufferA: GPUBuffer;
  scanBufferB: GPUBuffer;
  placementPipeline: GPUComputePipeline;
  placementBindGroup: GPUBindGroup;
  placementParamsBuffer: GPUBuffer;
  sortedIndicesBuffer: GPUBuffer;

  // Render (screen-space conic Gaussian, indexed through the sorted order).
  renderPipeline: GPURenderPipeline;
  renderBindGroup: GPUBindGroup;

  targetTexture: GPUTexture | null;
  targetView: GPUTextureView | null;
  targetWidth: number;
  targetHeight: number;
  targetFormat: GPUTextureFormat | null;
};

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
  _reserved0: u32,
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
// ellipse's orientation and elongation). Also writes each splat's positive
// view-space depth (for the counting sort below) and atomically tracks the
// min/max depth across all splats, so the sort can bucket with full
// precision over the *actual* depth range rather than the camera's full
// (often much larger) near/far range.
const GSPLAT_PROJECT_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
${QUAT_TO_MAT3_WGSL}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> positions: array<vec4f>;
@group(0) @binding(2) var<storage, read> scales: array<vec4f>;
@group(0) @binding(3) var<storage, read> rotations: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> conicOut: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> clipPosOut: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> depthOut: array<f32>;
@group(0) @binding(7) var<storage, read_write> depthRange: array<atomic<u32>>;

// Splats hidden here (behind-camera / degenerate covariance) get a
// negative depth sentinel (real depths are always positive: depth is
// -viewPos.z and valid splats are always in front of the near plane) so
// the later bucketize pass can detect and route them to bucket 0 without
// perturbing the min/max depth range; their conic/radius stay at zero, so
// they never rasterize any fragments regardless of which slot they end up
// in after sorting.
fn hide(index: u32) {
  depthOut[index] = -1.0;
  conicOut[index] = vec4f(0.0, 0.0, 0.0, 0.0);
  clipPosOut[index] = vec4f(0.0, 0.0, -2.0, 1.0);
}

@compute @workgroup_size(64)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let index = globalId.x;
  if (index >= frame.splatCount) {
    return;
  }

  let modelRot = quatToMat3(frame.modelQuat);
  let center = modelRot * positions[index].xyz;
  let viewPos4 = frame.viewMatrix * vec4f(center, 1.0);
  let viewPos = viewPos4.xyz;
  let clip = frame.projectionMatrix * viewPos4;

  if (viewPos.z >= -frame.nearClip || clip.w <= 1e-4) {
    hide(index);
    return;
  }
  let depth = -viewPos.z;
  depthOut[index] = depth;
  // Positive f32 bit patterns are monotonically ordered when reinterpreted
  // as u32, so plain atomicMin/atomicMax on the bitcast value works
  // directly -- no sign-flip trick needed since depth is always positive
  // here (behind-camera splats are already routed through hide() above).
  atomicMin(&depthRange[0], bitcast<u32>(depth));
  atomicMax(&depthRange[1], bitcast<u32>(depth));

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

// --- Back-to-front counting sort ---
//
// A naive per-frame GPU bitonic sort over the full splat count needs
// O(n log^2 n) comparator passes (e.g. ~190 sequential dispatches for
// ~270k splats), which dominates frame time even on capable GPUs. Instead,
// this stage sorts by bucketing each splat's depth into `BUCKET_COUNT`
// (65536) buckets spanning the *actual* min/max depth seen this frame
// (computed by the project pass above), then uses a classic parallel
// counting sort:
//
//   1. clear      - zero the per-bucket counts and reset the depth range.
//   2. project    - (previous shader) computes each splat's depth and
//                   atomically widens the min/max depth range.
//   3. bucketize  - maps each splat's depth into a bucket index and
//                   atomically increments that bucket's count.
//   4. scan-shift - right-shifts the bucket counts by one slot (bucket 0
//                   becomes 0; bucket i becomes the *original* count of
//                   bucket i-1), which turns the following inclusive scan
//                   into an *exclusive* prefix sum of the original counts
//                   -- i.e. each bucket's starting offset in the final
//                   sorted order.
//   5. scan-step  - `log2(BUCKET_COUNT)` Hillis-Steele inclusive-scan
//                   passes (offsets 1, 2, 4, ..., BUCKET_COUNT/2),
//                   ping-ponging between two buffers.
//   6. placement  - each splat atomically claims the next free slot in its
//                   bucket (starting from that bucket's scanned offset)
//                   and writes its own index there.
//
// Total per-frame dispatches: clear + bucketize + scan-shift +
// log2(65536) scan-steps + placement = 1 + 1 + 1 + 16 + 1 = 20, over
// buffers of at most `max(splatCount, BUCKET_COUNT)` elements -- a small
// fraction of the bitonic approach's cost, with full 16-bit depth ordering
// precision since the bucket range adapts to the scene every frame.
const GSPLAT_CLEAR_SHADER = /* wgsl */ `
struct ClearParams {
  bucketCount: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> params: ClearParams;
@group(0) @binding(1) var<storage, read_write> bucketCounts: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> depthRange: array<atomic<u32>>;

@compute @workgroup_size(256)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let i = globalId.x;
  if (i < params.bucketCount) {
    atomicStore(&bucketCounts[i], 0u);
  }
  if (i == 0u) {
    // 0x7f7fffff is the bit pattern of the largest finite f32 -- used as
    // "+infinity" for the running atomicMin so the first real depth always
    // wins. 0u (0.0) is the smallest possible non-negative depth bit
    // pattern, correct as the initial atomicMax value.
    atomicStore(&depthRange[0], 0x7f7fffffu);
    atomicStore(&depthRange[1], 0u);
  }
}
`;

const GSPLAT_BUCKETIZE_SHADER = /* wgsl */ `
struct BucketizeParams {
  splatCount: u32,
  bucketCount: u32,
  _pad0: u32,
  _pad1: u32,
}

@group(0) @binding(0) var<uniform> params: BucketizeParams;
@group(0) @binding(1) var<storage, read> depthIn: array<f32>;
@group(0) @binding(2) var<storage, read> depthRange: array<u32>;
@group(0) @binding(3) var<storage, read_write> bucketCounts: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> bucketIndexOut: array<u32>;

@compute @workgroup_size(64)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let index = globalId.x;
  if (index >= params.splatCount) {
    return;
  }
  let depth = depthIn[index];
  var bucket = 0u;
  if (depth >= 0.0) {
    let minDepth = bitcast<f32>(depthRange[0]);
    let maxDepth = bitcast<f32>(depthRange[1]);
    let range = max(1e-6, maxDepth - minDepth);
    let t = clamp((depth - minDepth) / range, 0.0, 1.0);
    bucket = min(params.bucketCount - 1u, u32(t * f32(params.bucketCount - 1u)));
  }
  bucketIndexOut[index] = bucket;
  atomicAdd(&bucketCounts[bucket], 1u);
}
`;

const GSPLAT_SCAN_SHIFT_SHADER = /* wgsl */ `
struct ScanShiftParams {
  bucketCount: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> params: ScanShiftParams;
@group(0) @binding(1) var<storage, read> countsIn: array<u32>;
@group(0) @binding(2) var<storage, read_write> scanOut: array<u32>;

@compute @workgroup_size(256)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let i = globalId.x;
  if (i >= params.bucketCount) {
    return;
  }
  if (i == 0u) {
    scanOut[i] = 0u;
  } else {
    scanOut[i] = countsIn[i - 1u];
  }
}
`;

const GSPLAT_SCAN_STEP_SHADER = /* wgsl */ `
struct ScanStepParams {
  offset: u32,
  bucketCount: u32,
  _pad0: u32,
  _pad1: u32,
}

@group(0) @binding(0) var<uniform> params: ScanStepParams;
@group(0) @binding(1) var<storage, read> scanIn: array<u32>;
@group(0) @binding(2) var<storage, read_write> scanOut: array<u32>;

@compute @workgroup_size(256)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let i = globalId.x;
  if (i >= params.bucketCount) {
    return;
  }
  if (i >= params.offset) {
    scanOut[i] = scanIn[i] + scanIn[i - params.offset];
  } else {
    scanOut[i] = scanIn[i];
  }
}
`;

const GSPLAT_PLACEMENT_SHADER = /* wgsl */ `
struct PlacementParams {
  splatCount: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> params: PlacementParams;
@group(0) @binding(1) var<storage, read> bucketIndexIn: array<u32>;
@group(0) @binding(2) var<storage, read_write> bucketCursor: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> sortedIndicesOut: array<u32>;

@compute @workgroup_size(64)
fn csMain(@builtin(global_invocation_id) globalId: vec3u) {
  let index = globalId.x;
  if (index >= params.splatCount) {
    return;
  }
  let bucket = bucketIndexIn[index];
  let slot = atomicAdd(&bucketCursor[bucket], 1u);
  sortedIndicesOut[slot] = index;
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

/** Precompute the fixed sequence of Hillis-Steele scan offsets
 * (1, 2, 4, ..., BUCKET_COUNT / 2) for the counting-sort prefix scan. */
function buildScanStepOffsets(bucketCount: number): number[] {
  const offsets: number[] = [];
  for (let offset = 1; offset < bucketCount; offset *= 2) {
    offsets.push(offset);
  }
  return offsets;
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
  sourceOrLoadResult: string | GSplatSource,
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
        ? await loadSourceUrl(sourceOrLoadResult, device)
        : sourceOrLoadResult;
      const numSplats = loadResult.buffers.numSplats;

      const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });

      // --- Decode (one-time; SOG sources only -- see `GSplatSource` and
      // the nullable decode* fields on `GSplatRuntime`) ---
      let decodeParamsBuffer: GPUBuffer | null = null;
      let scaleCodebookBuffer: GPUBuffer | null = null;
      let sh0CodebookBuffer: GPUBuffer | null = null;
      let decodePipeline: GPUComputePipeline | null = null;
      let decodeBindGroup: GPUBindGroup | null = null;
      let decoded = loadResult.kind !== 'sog';

      if (loadResult.kind === 'sog') {
        const sogResult = loadResult;
        decodeParamsBuffer = device.createBuffer({
          size: 64,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        scaleCodebookBuffer = device.createBuffer({
          size: 256 * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        sh0CodebookBuffer = device.createBuffer({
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
        decodePipeline = device.createComputePipeline({
          layout: device.createPipelineLayout({ bindGroupLayouts: [decodeBindGroupLayout] }),
          compute: { module: decodeModule, entryPoint: 'csMain' },
        });
        decodeBindGroup = device.createBindGroup({
          layout: decodeBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: decodeParamsBuffer } },
            { binding: 1, resource: sogResult.textures.meansL.createView() },
            { binding: 2, resource: sogResult.textures.meansU.createView() },
            { binding: 3, resource: sogResult.textures.quats.createView() },
            { binding: 4, resource: sogResult.textures.scales.createView() },
            { binding: 5, resource: sogResult.textures.sh0.createView() },
            { binding: 6, resource: sampler },
            { binding: 7, resource: { buffer: scaleCodebookBuffer } },
            { binding: 8, resource: { buffer: sh0CodebookBuffer } },
            { binding: 9, resource: { buffer: sogResult.buffers.positionsBuffer } },
            { binding: 10, resource: { buffer: sogResult.buffers.rotationsBuffer } },
            { binding: 11, resource: { buffer: sogResult.buffers.scalesBuffer } },
            { binding: 12, resource: { buffer: sogResult.buffers.colorsBuffer } },
          ],
        });

        device.queue.writeBuffer(scaleCodebookBuffer, 0, new Float32Array(sogResult.meta.scales.codebook));
        device.queue.writeBuffer(sh0CodebookBuffer, 0, new Float32Array(sogResult.meta.sh0.codebook));
        device.queue.writeBuffer(decodeParamsBuffer, 0, new Float32Array([
          sogResult.meta.means.mins[0], sogResult.meta.means.mins[1], sogResult.meta.means.mins[2], 0,
          sogResult.meta.means.maxs[0], sogResult.meta.means.maxs[1], sogResult.meta.means.maxs[2], 0,
        ]));
        // `texWidth`/`texHeight`/`splatCount` are declared `u32` in the WGSL
        // struct, so they must be written as actual 32-bit integers, not
        // folded into the preceding Float32Array (which would store the
        // IEEE-754 bit pattern of e.g. `522.0` instead of the integer `522`).
        device.queue.writeBuffer(decodeParamsBuffer, 32, new Uint32Array([
          sogResult.width, sogResult.height, numSplats, 0,
        ]));
      }

      // --- Per-frame shared uniform (view/projection/viewport/counts/model
      // rotation) ---
      const frameUniformBuffer = device.createBuffer({
        size: 176,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const frameUniformData = new Float32Array(32);

      // --- Project (per frame) ---
      const conicBuffer = device.createBuffer({
        size: numSplats * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const clipPosBuffer = device.createBuffer({
        size: numSplats * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const depthBuffer = device.createBuffer({
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const depthRangeBuffer = device.createBuffer({
        size: 8,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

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
          { binding: 6, resource: { buffer: depthBuffer } },
          { binding: 7, resource: { buffer: depthRangeBuffer } },
        ],
      });

      // --- Counting sort (per frame): clear -> bucketize -> scan-shift ->
      // scan-steps -> placement. See the shader doc comment above
      // GSPLAT_CLEAR_SHADER for the full algorithm description. All bind
      // groups are precomputed once here (buffer sizes are fixed for the
      // lifetime of this stage), so per-frame execution is just a fixed
      // sequence of dispatches with no further setup. ---
      const bucketCountsBuffer = device.createBuffer({
        size: BUCKET_COUNT * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const bucketIndexBuffer = device.createBuffer({
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const scanBufferA = device.createBuffer({
        size: BUCKET_COUNT * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const scanBufferB = device.createBuffer({
        size: BUCKET_COUNT * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const sortedIndicesBuffer = device.createBuffer({
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      const clearParamsBuffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(clearParamsBuffer, 0, new Uint32Array([BUCKET_COUNT, 0, 0, 0]));
      const clearBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const clearModule = device.createShaderModule({ code: GSPLAT_CLEAR_SHADER });
      const clearPipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [clearBindGroupLayout] }),
        compute: { module: clearModule, entryPoint: 'csMain' },
      });
      const clearBindGroup = device.createBindGroup({
        layout: clearBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: clearParamsBuffer } },
          { binding: 1, resource: { buffer: bucketCountsBuffer } },
          { binding: 2, resource: { buffer: depthRangeBuffer } },
        ],
      });

      const bucketizeParamsBuffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(bucketizeParamsBuffer, 0, new Uint32Array([numSplats, BUCKET_COUNT, 0, 0]));
      const bucketizeBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const bucketizeModule = device.createShaderModule({ code: GSPLAT_BUCKETIZE_SHADER });
      const bucketizePipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bucketizeBindGroupLayout] }),
        compute: { module: bucketizeModule, entryPoint: 'csMain' },
      });
      const bucketizeBindGroup = device.createBindGroup({
        layout: bucketizeBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: bucketizeParamsBuffer } },
          { binding: 1, resource: { buffer: depthBuffer } },
          { binding: 2, resource: { buffer: depthRangeBuffer } },
          { binding: 3, resource: { buffer: bucketCountsBuffer } },
          { binding: 4, resource: { buffer: bucketIndexBuffer } },
        ],
      });

      const scanShiftParamsBuffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(scanShiftParamsBuffer, 0, new Uint32Array([BUCKET_COUNT, 0, 0, 0]));
      const scanShiftBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const scanShiftModule = device.createShaderModule({ code: GSPLAT_SCAN_SHIFT_SHADER });
      const scanShiftPipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [scanShiftBindGroupLayout] }),
        compute: { module: scanShiftModule, entryPoint: 'csMain' },
      });
      // Shift reads the finalized bucketCounts and writes the shifted
      // sequence into scanBufferA (the first ping-pong buffer).
      const scanShiftBindGroup = device.createBindGroup({
        layout: scanShiftBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: scanShiftParamsBuffer } },
          { binding: 1, resource: { buffer: bucketCountsBuffer } },
          { binding: 2, resource: { buffer: scanBufferA } },
        ],
      });

      const scanStepBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const scanStepModule = device.createShaderModule({ code: GSPLAT_SCAN_STEP_SHADER });
      const scanStepPipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [scanStepBindGroupLayout] }),
        compute: { module: scanStepModule, entryPoint: 'csMain' },
      });
      // Hillis-Steele ping-pong: step i reads from A and writes to B when i
      // is even (0-based), and vice versa when odd. `BUCKET_SCAN_STEP_COUNT`
      // (16 for BUCKET_COUNT=65536) is even, so the final step (index 15,
      // odd) writes back into scanBufferA -- i.e. the finished exclusive
      // prefix sum always ends up in scanBufferA, which `placementBindGroup`
      // below relies on.
      const scanSteps: ScanStep[] = buildScanStepOffsets(BUCKET_COUNT).map((offset, stepIndex) => {
        const paramsBuffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(paramsBuffer, 0, new Uint32Array([offset, BUCKET_COUNT, 0, 0]));
        const readFromA = stepIndex % 2 === 0;
        const bindGroup = device.createBindGroup({
          layout: scanStepBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: paramsBuffer } },
            { binding: 1, resource: { buffer: readFromA ? scanBufferA : scanBufferB } },
            { binding: 2, resource: { buffer: readFromA ? scanBufferB : scanBufferA } },
          ],
        });
        return { paramsBuffer, bindGroup };
      });

      const placementParamsBuffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(placementParamsBuffer, 0, new Uint32Array([numSplats, 0, 0, 0]));
      const placementBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const placementModule = device.createShaderModule({ code: GSPLAT_PLACEMENT_SHADER });
      const placementPipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [placementBindGroupLayout] }),
        compute: { module: placementModule, entryPoint: 'csMain' },
      });
      const placementBindGroup = device.createBindGroup({
        layout: placementBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: placementParamsBuffer } },
          { binding: 1, resource: { buffer: bucketIndexBuffer } },
          { binding: 2, resource: { buffer: scanBufferA } },
          { binding: 3, resource: { buffer: sortedIndicesBuffer } },
        ],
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
        decoded,
        frameUniformBuffer,
        frameUniformData,
        projectPipeline,
        projectBindGroup,
        conicBuffer,
        clipPosBuffer,
        depthBuffer,
        depthRangeBuffer,
        clearPipeline,
        clearBindGroup,
        clearParamsBuffer,
        bucketizePipeline,
        bucketizeBindGroup,
        bucketizeParamsBuffer,
        bucketCountsBuffer,
        bucketIndexBuffer,
        scanShiftPipeline,
        scanShiftBindGroup,
        scanShiftParamsBuffer,
        scanStepPipeline,
        scanSteps,
        scanBufferA,
        scanBufferB,
        placementPipeline,
        placementBindGroup,
        placementParamsBuffer,
        sortedIndicesBuffer,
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
      new Uint32Array([runtimeState.loadResult.buffers.numSplats, 0, 0, 0]),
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
    rt.decodeParamsBuffer?.destroy();
    rt.scaleCodebookBuffer?.destroy();
    rt.sh0CodebookBuffer?.destroy();
    rt.frameUniformBuffer.destroy();
    rt.conicBuffer.destroy();
    rt.clipPosBuffer.destroy();
    rt.depthBuffer.destroy();
    rt.depthRangeBuffer.destroy();
    rt.clearParamsBuffer.destroy();
    rt.bucketizeParamsBuffer.destroy();
    rt.bucketCountsBuffer.destroy();
    rt.bucketIndexBuffer.destroy();
    rt.scanShiftParamsBuffer.destroy();
    for (const step of rt.scanSteps) {
      step.paramsBuffer.destroy();
    }
    rt.scanBufferA.destroy();
    rt.scanBufferB.destroy();
    rt.placementParamsBuffer.destroy();
    rt.sortedIndicesBuffer.destroy();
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
      // camera-dependent projection below. Raw (e.g. PLY) sources start
      // with `decoded` already true, so this never runs for them.
      if (!runtime.decoded && runtime.decodePipeline && runtime.decodeBindGroup) {
        computePass.setPipeline(runtime.decodePipeline);
        computePass.setBindGroup(0, runtime.decodeBindGroup);
        computePass.dispatchWorkgroups(Math.ceil(numSplats / 64));
        runtime.decoded = true;
      }

      // Counting sort: clear -> project -> bucketize -> scan-shift ->
      // scan-steps -> placement (see the doc comment above
      // GSPLAT_CLEAR_SHADER). `clear` must run *before* `project`, since
      // project's atomicMin/atomicMax calls widen `depthRange` from
      // whatever clear just reset it to; running clear any later would
      // wipe out project's freshly computed depth range.
      const bucketWorkgroups = Math.ceil(BUCKET_COUNT / 256);
      computePass.setPipeline(runtime.clearPipeline);
      computePass.setBindGroup(0, runtime.clearBindGroup);
      computePass.dispatchWorkgroups(bucketWorkgroups);

      computePass.setPipeline(runtime.projectPipeline);
      computePass.setBindGroup(0, runtime.projectBindGroup);
      computePass.dispatchWorkgroups(Math.ceil(numSplats / 64));

      computePass.setPipeline(runtime.bucketizePipeline);
      computePass.setBindGroup(0, runtime.bucketizeBindGroup);
      computePass.dispatchWorkgroups(Math.ceil(numSplats / 64));

      computePass.setPipeline(runtime.scanShiftPipeline);
      computePass.setBindGroup(0, runtime.scanShiftBindGroup);
      computePass.dispatchWorkgroups(bucketWorkgroups);

      computePass.setPipeline(runtime.scanStepPipeline);
      for (const step of runtime.scanSteps) {
        computePass.setBindGroup(0, step.bindGroup);
        computePass.dispatchWorkgroups(bucketWorkgroups);
      }

      computePass.setPipeline(runtime.placementPipeline);
      computePass.setBindGroup(0, runtime.placementBindGroup);
      computePass.dispatchWorkgroups(Math.ceil(numSplats / 64));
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

export function disposeGSplatRuntime(loadResult: GSplatSource): void {
  disposeGSplatBuffers(loadResult.buffers);
  if (loadResult.kind === 'sog') {
    loadResult.textures.meansL.destroy();
    loadResult.textures.meansU.destroy();
    loadResult.textures.quats.destroy();
    loadResult.textures.scales.destroy();
    loadResult.textures.sh0.destroy();
  }
}

/** Loads a Gaussian splat asset from a URL, dispatching to the SOG or PLY
 * loader based on file extension (`.ply`/`.zip` -> `loadPlyFromUrl`,
 * everything else -> `loadSogFromUrl`). */
async function loadSourceUrl(url: string, device: GPUDevice): Promise<GSplatSource> {
  const lower = url.toLowerCase();
  if (lower.endsWith('.ply') || lower.endsWith('.zip')) {
    return loadPlyFromUrl(url, device);
  }
  return loadSogFromUrl(url, device);
}
