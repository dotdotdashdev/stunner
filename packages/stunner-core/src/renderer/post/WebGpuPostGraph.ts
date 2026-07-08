import type { RendererConfig, Tonemapper, LodConfig, CompressedTextureFamily } from '../config/RendererConfig';
import { Camera } from '../../camera/Camera';
import { FrameResourceStore } from '../graph/FrameResourceStore';
import type { RenderPassTimingResult } from '../graph/RenderGraphTypes';
import type { PbrMaterial } from '../mesh/MaterialTypes';
import type { ClusterGridInfo } from '../cluster/ClusterGrid';
import { assignLightsToClusters, createClusterAssignmentScratch } from '../cluster/ClusterAssignment';
import type { RenderLight } from '../lights/LightTypes';
import type {
  RenderScene,
  SceneExternalInstanceBufferBinding,
  SceneInstancedDrawSource,
  SceneInstancedRigResources,
  SceneInstancedMesh,
  SceneMeshInstance,
  DynamicTextureSource,
} from '../mesh/SceneTypes';
import { mat4Identity } from '../mesh/SceneTypes';
import { VERTEX_STRIDE_BYTES, type MeshGeometry } from '../mesh/MeshTypes';

type TextureHandle = {
  texture: GPUTexture;
  view: GPUTextureView;
  format: GPUTextureFormat;
};

type SceneBlendMode = 'alpha' | 'additive' | 'multiply';

const resolveSceneBlendMode = (material: { blendMode?: 'alpha' | 'additive' | 'multiply' }): SceneBlendMode =>
  material.blendMode ?? 'alpha';

type GpuMesh = {
  vertexBuffer: GPUBuffer;
  vertexBufferSize: number;
  indexBuffer: GPUBuffer;
  indexBufferSize: number;
  indexCount: number;
  geometryVersion: number;
  materialBuffer: GPUBuffer;
  transformBuffer: GPUBuffer;
  baseColorView: GPUTextureView;
  normalView: GPUTextureView;
  ormView: GPUTextureView;
  aoView: GPUTextureView;
  rmView: GPUTextureView;
  roughnessView: GPUTextureView;
  metallicView: GPUTextureView;
  anisotropyView: GPUTextureView;
  emissiveView: GPUTextureView;
  meshBindGroup: GPUBindGroup;
  transparentMeshBindGroup: GPUBindGroup;
  /** Bind groups for non-default transparent blend pipelines, populated lazily. */
  transparentExtraMeshBindGroups: Map<GPURenderPipeline, GPUBindGroup>;
  worldTransform: Float32Array;
  boundsCenter: [number, number, number];
  boundsExtents: [number, number, number];
  boundsRadius: number;
  transparent: boolean;
  transparentBlendMode: SceneBlendMode;
  /** When true, render ignoring the depth buffer so it always draws on top. */
  alwaysOnTop: boolean;
  castsShadows: boolean;
  receivesShadows: boolean;
  shadowBindGroup: GPUBindGroup;
};

type LoadedTexture = {
  texture: GPUTexture;
  view: GPUTextureView;
  estimatedBytes?: number;
};

type DynamicTextureEntry = {
  texture: GPUTexture;
  view: GPUTextureView;
  format: GPUTextureFormat;
  width: number;
  height: number;
  kind: 'renderTarget' | 'canvas';
  /** Last uploaded canvas version (canvas kind only). */
  uploadedVersion?: number;
  estimatedBytes: number;
};

const ESTIMATED_DYNAMIC_PIPELINE_BYTES = 512 * 1024;

type GpuInstancedMesh = {
  vertexBuffer: GPUBuffer;
  vertexBufferSize: number;
  indexBuffer: GPUBuffer;
  indexBufferSize: number;
  geometryVersion: number;
  skinJointBuffer: GPUBuffer | null;
  skinWeightBuffer: GPUBuffer | null;
  skinVertexCount: number;
  rigPaletteBuffer: GPUBuffer | null;
  rigPaletteMaxMatrices: number;
  rigEnabled: boolean;
  indexCount: number;
  instanceBuffer: GPUBuffer;
  instanceCapacity: number;
  instanceCount: number;
  drawProfile: 'standard' | 'rigged';
  drawSourceMode: 'cpuPacked' | 'gpuExternal';
  externalInstanceBuffers: SceneExternalInstanceBufferBinding[];
  externalPipelineSignature?: string;
  materialBuffer: GPUBuffer;
  instancedMaterialTableBuffer: GPUBuffer;
  instancedMaterialCount: number;
  baseColorArrayId?: string;
  baseColorView: GPUTextureView;
  normalView: GPUTextureView;
  ormView: GPUTextureView;
  aoView: GPUTextureView;
  rmView: GPUTextureView;
  roughnessView: GPUTextureView;
  metallicView: GPUTextureView;
  anisotropyView: GPUTextureView;
  emissiveView: GPUTextureView;
  meshBindGroup: GPUBindGroup;
  riggedMeshBindGroup: GPUBindGroup | null;
  transparent: boolean;
  transparentBlendMode: SceneBlendMode;
  alwaysOnTop: boolean;
  castsShadows: boolean;
  localBoundsCenter: [number, number, number];
  localBoundsRadius: number;
  worldBoundsCenter: [number, number, number];
  worldBoundsRadius: number;
};

export type WebGpuPostGraphShaderId =
  | 'sky'
  | 'scene'
  | 'sceneInstanced'
  | 'ambientOcclusion'
  | 'emissiveEffectsAccumulation'
  | 'bloomPrefilter'
  | 'bloomBlurHorizontal'
  | 'bloomBlurVertical'
  | 'depthOfFieldPrefilter'
  | 'depthOfFieldBlurHorizontal'
  | 'depthOfFieldBlurVerticalCombine'
  | 'motionBlur'
  | 'lightShafts'
  | 'lightShaftsBlurHorizontal'
  | 'lightShaftsBlurVertical'
  | 'composite'
  | 'fxaa'
  | 'smaa'
  | 'present'
  | 'upscale';

export type WebGpuPostGraphShaderOverrides = Partial<Record<WebGpuPostGraphShaderId, string>>;

export type WebGpuStageInjectionPoint = 'pre-scene' | 'pre-post' | 'pre-composite';

export type WebGpuStageFailurePolicy = 'fail-fast' | 'skip-stage';

export type WebGpuStageResourceKind =
  | 'buffer'
  | 'texture-handle'
  | 'texture-view'
  | 'sampler'
  | 'number'
  | 'boolean'
  | 'string'
  | 'object';

export type WebGpuStageResourceContract = {
  name: string;
  kind?: WebGpuStageResourceKind;
  required?: boolean;
};

export type WebGpuStageContext = {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  config: RendererConfig;
  frameIndex: number;
  timeSeconds: number;
  deltaTimeMs: number;
  width: number;
  height: number;
  resources: FrameResourceStore;
};

export type WebGpuStage = {
  name: string;
  injectionPoint: WebGpuStageInjectionPoint;
  order?: number;
  enabled?: (config: RendererConfig) => boolean;
  reads?: WebGpuStageResourceContract[];
  writes?: WebGpuStageResourceContract[];
  execute: (context: WebGpuStageContext) => void;
};

type RegisteredWebGpuStage = WebGpuStage & {
  registrationIndex: number;
};

type WebGpuPostGraphOptions = {
  shaderOverrides?: WebGpuPostGraphShaderOverrides;
  stages?: WebGpuStage[];
  stageFailurePolicy?: WebGpuStageFailurePolicy;
  stageCpuBudgetMs?: number;
  warnOnExternalLayoutMismatch?: boolean;
  /**
   * Initial LOD configuration. `mipLodBias` and `maxAnisotropy` are
   * baked into samplers at construction time — changing them at runtime
   * via `applyLodConfig` only affects subsequently created samplers, so
   * a renderer reload is required for the existing material/environment
   * samplers to pick up new values. `maxTextureSize` is read at every
   * texture upload, so subsequent loads honor the latest cap. Cached
   * textures are not re-uploaded; clear the cache (or restart the
   * renderer) to force re-evaluation.
   */
  lod?: LodConfig;
};

const MAX_REFLECTION_PROBES = 4;
const MAX_PLANAR_REFLECTIONS = 2;
/**
 * Compile-time upper bound on the screen-space refraction march loop. The
 * per-material `refractionSteps` value gates which iterations are active
 * via a step mask, so increasing this only costs additional texture taps
 * for materials that opt in (typical default is 12).
 */
const REFRACTION_MARCH_STEPS_MAX = 32;
const REFRACTION_MARCH_STEPS_MAX_F = `${REFRACTION_MARCH_STEPS_MAX}.0`;
const POST_UNIFORM_FLOAT_COUNT = 152;
const SCENE_UNIFORM_FLOAT_COUNT = 68;
const MAX_SHADOW_CASTERS = 256;
const SHADOW_CASTER_FLOAT_COUNT = MAX_SHADOW_CASTERS * 4;
const MAX_DYNAMIC_POINT_LIGHTS = 256;
const POINT_LIGHT_FLOAT_COUNT = (1 + MAX_DYNAMIC_POINT_LIGHTS * 4) * 4;
const CLUSTER_UNIFORM_FLOAT_COUNT = 8;
const MAX_SAFE_CLUSTER_COUNT = 131072;
const MATERIAL_UNIFORM_FLOAT_COUNT = 28;
const TRANSFORM_UNIFORM_FLOAT_COUNT = 16;
const SHADOW_MAP_UNIFORM_FLOAT_COUNT = 24;
const INSTANCE_TRANSFORM_FLOAT_COUNT = 16;
const INSTANCE_CUSTOM_FLOAT_COUNT = 4;
const INSTANCE_CUSTOM_SLOT_COUNT = 2;
const INSTANCE_MATERIAL_INDEX_FLOAT_COUNT = 1;
const INSTANCE_STRIDE_FLOAT_COUNT =
  INSTANCE_TRANSFORM_FLOAT_COUNT +
  INSTANCE_CUSTOM_FLOAT_COUNT * INSTANCE_CUSTOM_SLOT_COUNT +
  INSTANCE_MATERIAL_INDEX_FLOAT_COUNT;
const INSTANCED_MATERIAL_RECORD_FLOAT_COUNT = 28;
const SKIN_JOINT_STRIDE_BYTES = 8;
const SKIN_WEIGHT_STRIDE_BYTES = 16;

const tonemapperToIndex = (tonemapper: Tonemapper): number => {
  if (tonemapper === 'filmic') {
    return 1;
  }
  if (tonemapper === 'reinhard') {
    return 2;
  }
  return 0;
};

/**
 * Internal fallback used when the host omits `lod` from the post graph
 * options. Mirrors the renderer's neutral 'high' preset so behavior is
 * indistinguishable from the pre-LOD codebase.
 */
const DEFAULT_LOD_CONFIG: LodConfig = {
  enabled: false,
  qualityPreset: 'high',
  instanceDensity: 1,
  tessellationFactor: 1,
  shadowDistanceMultiplier: 1,
  maxTextureSize: 0,
  mipLodBias: 0,
  maxAnisotropy: 8,
  preferCompressedTextures: true,
  allowedCompressedFormats: [],
  renderScale: 1,
};

/**
 * Build the material sampler descriptor for a given LOD config. When LOD
 * is disabled, mip bias is forced to 0 and anisotropy to 1 so the
 * sampler matches the historical default exactly.
 */
const buildMaterialSamplerDescriptor = (lod: LodConfig): GPUSamplerDescriptor => {
  const enabled = lod.enabled;
  return {
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    lodMinClamp: 0,
    lodMaxClamp: 32,
    maxAnisotropy: enabled ? lod.maxAnisotropy : 1,
  };
};
const buildEnvironmentSamplerDescriptor = (lod: LodConfig): GPUSamplerDescriptor => {
  const enabled = lod.enabled;
  return {
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'clamp-to-edge',
    lodMinClamp: 0,
    lodMaxClamp: 32,
    maxAnisotropy: enabled ? lod.maxAnisotropy : 1,
  };
};

/**
 * Detect which compressed texture families the device exposes. Returned
 * once at construction; the device feature list is immutable for the
 * device's lifetime, so no live updates are needed.
 */
const detectSupportedCompressedFamilies = (
  device: GPUDevice,
): ReadonlySet<CompressedTextureFamily> => {
  const set = new Set<CompressedTextureFamily>();
  if (device.features.has('texture-compression-bc')) {
    set.add('bc');
  }
  if (device.features.has('texture-compression-etc2')) {
    set.add('etc2');
  }
  if (device.features.has('texture-compression-astc')) {
    set.add('astc');
  }
  return set;
};

/**
 * Resolve the active compressed texture family for the current LOD
 * config, considering both the device capabilities and the user-supplied
 * `allowedCompressedFormats` whitelist. Returns `null` when no family
 * is acceptable; callers must fall back to RGBA8.
 *
 * Selection order is `bc → astc → etc2`, prioritising desktop hardware
 * (BC is universal on PC GPUs) before mobile families.
 */
const resolveCompressedFamily = (
  lod: LodConfig,
  supported: ReadonlySet<CompressedTextureFamily>,
): CompressedTextureFamily | null => {
  if (!lod.enabled || !lod.preferCompressedTextures) {
    return null;
  }
  const allowed = lod.allowedCompressedFormats.length === 0
    ? (['bc', 'astc', 'etc2'] as const)
    : lod.allowedCompressedFormats;
  for (const family of ['bc', 'astc', 'etc2'] as const) {
    if (allowed.includes(family) && supported.has(family)) {
      return family;
    }
  }
  return null;
};

/**
 * Downsample an `ImageBitmap` to fit inside `maxDimension` (longest
 * edge) using a Canvas2D bilinear pass. Returns the original bitmap
 * untouched when no resize is required, so the call is free for assets
 * that already fit. The returned bitmap must be `close()`d by the
 * caller after upload.
 *
 * `maxDimension <= 0` is treated as "no cap".
 */
const downsampleImageBitmap = async (
  image: ImageBitmap,
  maxDimension: number,
): Promise<ImageBitmap> => {
  if (maxDimension <= 0) {
    return image;
  }
  const longest = Math.max(image.width, image.height);
  if (longest <= maxDimension) {
    return image;
  }
  const scale = maxDimension / longest;
  const targetWidth = Math.max(1, Math.round(image.width * scale));
  const targetHeight = Math.max(1, Math.round(image.height * scale));
  // Prefer OffscreenCanvas in worker-friendly contexts, but fall back to
  // the resize options on createImageBitmap, which every modern browser
  // implements with an internal high-quality filter.
  const resized = await createImageBitmap(image, 0, 0, image.width, image.height, {
    resizeWidth: targetWidth,
    resizeHeight: targetHeight,
    resizeQuality: 'high',
  });
  image.close();
  return resized;
};


const SCENE_UNIFORMS_WGSL = /* wgsl */ `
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
}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
`;

const POST_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  time: f32, width: f32, height: f32, bloomIntensity: f32,
  bloomThreshold: f32, bloomKnee: f32, dofFocusDistance: f32, dofFocusRange: f32,
  dofAperture: f32, dofMaxCoc: f32, tonemapper: f32, exposure: f32,
  contrast: f32, saturation: f32, temperature: f32, tint: f32,
  aoEnabled: f32, aoIntensity: f32, aoRadius: f32, _padC: f32,
  bloomEnabled: f32, dofEnabled: f32, _padDof1: f32, debugView: f32,
  motionBlurEnabled: f32, motionBlurStrength: f32, motionBlurShutterScale: f32, motionBlurSamples: f32,
  motionDeltaRight: f32, motionDeltaUp: f32, motionDeltaForward: f32, _pad7: f32,
  clusterTileX: f32, clusterTileY: f32, shadowsEnabled: f32, colorGradingEnabled: f32,
  _padReserved0: f32, _padReserved1: f32, _padReserved2: f32, _padReserved3: f32,
  _padReserved4: f32, _padReserved5: f32, _padReserved6: f32, reflectionMode: f32,
  reflectionProbeCount: f32, planarReflectionCount: f32, probeReflectionStrength: f32, planarReflectionStrength: f32,
  reflectionEdgeFadeStart: f32, reflectionEdgeFadeEnd: f32, environmentEnabled: f32, environmentIntensity: f32,
  cameraForward: vec3f, _pad8: f32,
  cameraRight: vec3f, _pad9: f32,
  cameraUp: vec3f, _pad10: f32,
  cameraPosition: vec3f, _pad15: f32,
  cameraFovY: f32, cameraNear: f32, cameraFar: f32, skyHorizonBlendStart: f32,
  skyHorizonBlendEnd: f32, skyHorizonFogInfluence: f32, skyGroundLift: f32, _pad11: f32,
  skyColorAboveHorizon: vec3f, _pad12: f32,
  skyColorBelowHorizon: vec3f, _pad13: f32,
  skyHorizonFogColor: vec3f, _pad14: f32,
  keyLightDir: vec3f, directionalLightingIntensity: f32,
  lightShaftsEnabled: f32, _padLsMode: f32, lightShaftsIntensity: f32, lightShaftsDecay: f32,
  lightShaftsSamples: f32, lightShaftsThreshold: f32, emissiveEffectsHistoryReady: f32, _padLs1: f32,
  emissiveEffectsEnabled: f32, emissiveTrailLength: f32, emissiveEffectsBlur: f32, emissiveEffectsBoost: f32,
  reflectionProbePositionRadius: array<vec4f, ${MAX_REFLECTION_PROBES}>,
  reflectionProbeTintStrength: array<vec4f, ${MAX_REFLECTION_PROBES}>,
  planarReflectionNormalOffset: array<vec4f, ${MAX_PLANAR_REFLECTIONS}>,
  planarReflectionParams: array<vec4f, ${MAX_PLANAR_REFLECTIONS}>,
}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
`;

const FULLSCREEN_VS_WGSL = /* wgsl */ `
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f, }
@vertex fn vsMain(@builtin(vertex_index) vi: u32) -> VsOut {
  var p = array<vec2f, 3>(vec2f(-1, -3), vec2f(3, 1), vec2f(-1, 1));
  var o: VsOut;
  o.position = vec4f(p[vi], 0, 1);
  o.uv = p[vi] * 0.5 + vec2f(0.5);
  return o;
}
`;

// Downsample shader used to build texture mip chains (WebGPU has no built-in
// mipmap generation). Renders a fullscreen triangle sampling the parent level
// with linear filtering. `uv.y` is flipped so mip texel orientation matches the
// base level uploaded via `copyExternalImageToTexture`.
const MIPMAP_SHADER = /* wgsl */ `
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f, }
@vertex fn vsMain(@builtin(vertex_index) vi: u32) -> VsOut {
  var p = array<vec2f, 3>(vec2f(-1, -3), vec2f(3, 1), vec2f(-1, 1));
  var o: VsOut;
  o.position = vec4f(p[vi], 0, 1);
  o.uv = vec2f(p[vi].x * 0.5 + 0.5, 0.5 - p[vi].y * 0.5);
  return o;
}
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  return textureSample(srcTex, srcSamp, in.uv);
}
`;

const SKY_SHADER = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}
struct SkyOut {
  @location(0) hdr: vec4f,
  @location(1) normal: vec4f,
  @location(2) material: vec4f,
  @location(3) emissive: vec4f,
}
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f, }
@vertex fn vsMain(@builtin(vertex_index) vi: u32) -> VsOut {
  var p = array<vec2f, 3>(vec2f(-1, -3), vec2f(3, 1), vec2f(-1, 1));
  var o: VsOut;
  o.position = vec4f(p[vi], 0.9999, 1);
  o.uv = p[vi] * 0.5 + vec2f(0.5);
  return o;
}
@fragment fn fsMain(in: VsOut) -> SkyOut {
  let ndc = in.uv * 2.0 - vec2f(1.0);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let tanFov = tan(frame.cameraFovY * 0.5);
  let rayDir = normalize(
    frame.cameraForward +
    frame.cameraRight * (ndc.x * aspect * tanFov) +
    frame.cameraUp * (ndc.y * tanFov)
  );
  let origin = frame.cameraPosition;
  let skyEnabled = frame.skyHorizonFogInfluence >= 0.0;
  let horizon = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  let ground = vec3f(0.02, 0.025, 0.03) + vec3f(frame.skyGroundLift, frame.skyGroundLift, frame.skyGroundLift);
  var sky = mix(frame.skyColorBelowHorizon, frame.skyColorAboveHorizon, horizon);
  if (skyEnabled) {
    let cp = rayDir.x * 5.5 + rayDir.z * 4.5 + origin.x * 0.22 + origin.z * 0.17 + frame.time * 0.08;
    let cloud = sin(cp) * 0.5 + 0.5;
    sky = sky + vec3f(cloud * 0.025, cloud * 0.018, cloud * 0.012);
    let azimuth = clamp(rayDir.x * 0.5 + 0.5, 0.0, 1.0);
    sky = sky + vec3f(0.018, 0.012, 0.008) * (azimuth - 0.5);
  } else {
    sky = vec3f(0.0, 0.0, 0.0);
  }
  let sunExponent = 220.0 / max(0.05, frame.keyLightSourceSize);
  let sunVisible = step(0.5, frame.keyLightSourceVisible);
  let sunCos = max(dot(rayDir, normalize(frame.keyLightDir)), 0.0);
  let hardDisk = step(pow(0.5, 1.0 / sunExponent), sunCos);
  let softDisk = pow(sunCos, sunExponent);
  let edgeSoftness = clamp(frame.keyLightSourceEdgeSoftness, 0.0, 1.0);
  let sunAmount = mix(hardDisk, softDisk, edgeSoftness) * sunVisible;
  let sunContribution = frame.keyLightColor * sunAmount * max(0.0, frame.directionalLightingEnabled);
  let sunEmissive = sunContribution * step(0.5, frame.keyLightSourceEmissive);
  sky = sky + sunContribution;
  if (skyEnabled) {
    sky = mix(ground, sky, smoothstep(frame.skyHorizonBlendStart, frame.skyHorizonBlendEnd, rayDir.y));
  }
  if (skyEnabled && frame.fogEnabled > 0.5) {
    sky = mix(sky, frame.skyHorizonFogColor, clamp((1.0 - horizon) * frame.skyHorizonFogInfluence, 0.0, 1.0));
  }
  var o: SkyOut;
  o.hdr = vec4f(sky, 1);
  o.normal = vec4f(0.5, 0.5, 1, 0);
  o.material = vec4f(0, 1, 1, 0);
  o.emissive = vec4f(sunEmissive, 1);
  return o;
}
`;

const SCENE_SHADER = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}
struct ShadowCasterUniforms {
  casters: array<vec4f, ${MAX_SHADOW_CASTERS}>,
}
@group(0) @binding(1) var<uniform> shadowCasters: ShadowCasterUniforms;

struct PointLightUniforms {
  data: array<vec4f, ${1 + MAX_DYNAMIC_POINT_LIGHTS * 4}>,
}
@group(0) @binding(2) var<uniform> pointLights: PointLightUniforms;

struct ClusterUniforms {
  params0: vec4f,
  params1: vec4f,
}
@group(0) @binding(3) var<uniform> clusterInfo: ClusterUniforms;

struct ClusterRecordBuffer {
  records: array<vec2u>,
}
@group(0) @binding(4) var<storage, read> clusterRecords: ClusterRecordBuffer;

struct ClusterLightIndexBuffer {
  indices: array<u32>,
}
@group(0) @binding(5) var<storage, read> clusterLightIndices: ClusterLightIndexBuffer;

struct ShadowMapUniforms {
  rightMinX: vec4f,
  upMinY: vec4f,
  forwardNear: vec4f,
  originMaxX: vec4f,
  maxYFarModeStrength: vec4f,
  params: vec4f,
}
@group(0) @binding(6) var<uniform> shadowMap: ShadowMapUniforms;
@group(0) @binding(7) var shadowMapTexture: texture_depth_2d;

struct MaterialUniforms {
  baseColor: vec4f,
  uvScaleOffset: vec4f,
  emissive: vec3f, emissiveIntensity: f32,
  metallic: f32, roughness: f32, twoSided: f32, transparent: f32,
  shadowFlags: vec4f,
  extensionParams: vec4f,
  refractionParams: vec4f,
}
struct TransformUniforms { model: mat4x4f, }
@group(1) @binding(0) var<uniform> material: MaterialUniforms;
@group(1) @binding(1) var<uniform> transform: TransformUniforms;
@group(1) @binding(2) var baseColorTex: texture_2d<f32>;
@group(1) @binding(3) var baseColorSamp: sampler;
@group(1) @binding(4) var normalTex: texture_2d<f32>;
@group(1) @binding(5) var ormTex: texture_2d<f32>;
@group(1) @binding(6) var aoTex: texture_2d<f32>;
@group(1) @binding(7) var rmTex: texture_2d<f32>;
@group(1) @binding(8) var roughnessTex: texture_2d<f32>;
@group(1) @binding(9) var metallicTex: texture_2d<f32>;
@group(1) @binding(10) var anisotropyTex: texture_2d<f32>;
@group(1) @binding(11) var emissiveTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) uv: vec2f,
  @location(3) worldTangent: vec3f,
  @location(4) tangentSign: f32,
}
fn computeNormalMatrix(model: mat4x4f) -> mat3x3f {
  let linear = mat3x3f(model[0].xyz, model[1].xyz, model[2].xyz);
  let c0 = linear[0];
  let c1 = linear[1];
  let c2 = linear[2];
  let r0 = cross(c1, c2);
  let r1 = cross(c2, c0);
  let r2 = cross(c0, c1);
  let det = dot(c0, r0);
  if (abs(det) < 1e-8) {
    return linear;
  }
  let invDet = 1.0 / det;
  // (r0, r1, r2) are the rows of inverse(M); building them as columns yields inverse-transpose(M).
  return mat3x3f(r0 * invDet, r1 * invDet, r2 * invDet);
}
@vertex fn vsMain(
  @location(0) pos: vec3f, @location(1) norm: vec3f,
  @location(2) uv: vec2f,  @location(3) tangent: vec4f,
) -> VsOut {
  let wp4 = transform.model * vec4f(pos, 1.0);
  let wp = wp4.xyz;
  let m = transform.model;
  let normalMatrix = computeNormalMatrix(m);
  let nWorld = normalMatrix * norm;
  let nLenSq = dot(nWorld, nWorld);
  let wn = select(vec3f(0.0, 1.0, 0.0), nWorld * inverseSqrt(max(nLenSq, 1e-12)), nLenSq > 1e-8);
  let tWorld = (m * vec4f(tangent.xyz, 0.0)).xyz;
  let tLenSq = dot(tWorld, tWorld);
  let wt = select(vec3f(1.0, 0.0, 0.0), tWorld * inverseSqrt(max(tLenSq, 1e-12)), tLenSq > 1e-8);

  let r = frame.cameraRight;
  let u = frame.cameraUp;
  let f = frame.cameraForward;
  let e = frame.cameraPosition;
  let vx = vec4f(r.x, u.x, -f.x, 0);
  let vy = vec4f(r.y, u.y, -f.y, 0);
  let vz = vec4f(r.z, u.z, -f.z, 0);
  let vw = vec4f(-dot(r, e), -dot(u, e), dot(f, e), 1);
  let view = mat4x4f(vx, vy, vz, vw);
  let vp4 = view * wp4;

  let near = frame.cameraNear; let far = frame.cameraFar;
  let fv = 1.0 / tan(frame.cameraFovY * 0.5);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let rInv = 1.0 / (near - far);
  let clip = vec4f(vp4.x * fv / aspect, vp4.y * fv, vp4.z * far * rInv + far * near * rInv, -vp4.z);

  var o: VsOut;
  o.clipPos = clip;
  o.worldPos = wp;
  o.worldNormal = wn;
  o.uv = uv;
  o.worldTangent = wt;
  o.tangentSign = tangent.w;
  return o;
}

const PI: f32 = 3.14159265;
fn dGGX(NdotH: f32, r: f32) -> f32 {
  let a2 = r * r * r * r;
  let d = NdotH * NdotH * (a2 - 1) + 1;
  return a2 / (PI * d * d);
}
fn gSchlick(NdotV: f32, r: f32) -> f32 {
  let k = (r + 1) * (r + 1) / 8;
  return NdotV / (NdotV * (1 - k) + k);
}
fn gSmith(ndv: f32, ndl: f32, r: f32) -> f32 {
  return gSchlick(ndv, r) * gSchlick(ndl, r);
}
fn fSchlick(cos: f32, f0: vec3f) -> vec3f {
  return f0 + (vec3f(1) - f0) * pow(clamp(1 - cos, 0, 1), 5);
}
fn safeNormalize2(v: vec2f, fallback: vec2f) -> vec2f {
  let lenSq = dot(v, v);
  if (!(lenSq > 1e-8)) {
    return fallback;
  }
  return v * inverseSqrt(lenSq);
}
fn safeNormalize3(v: vec3f, fallback: vec3f) -> vec3f {
  let lenSq = dot(v, v);
  if (!(lenSq > 1e-8)) {
    return fallback;
  }
  return v * inverseSqrt(lenSq);
}
fn applyAnisotropicRoughness(rou: f32, N: vec3f, H: vec3f, anisoDir: vec3f, anisotropyStrength: f32) -> f32 {
  let tangentHalf = H - N * dot(H, N);
  let tangentHalfLength = length(tangentHalf);
  if (tangentHalfLength < 0.0001) {
    return clamp(rou, 0.04, 1.0);
  }
  let projectedHalf = tangentHalf / tangentHalfLength;
  let alignment = dot(projectedHalf, anisoDir);
  let anisotropy = clamp(anisotropyStrength, 0.0, 1.0);
  let narrow = mix(1.0, 0.42, anisotropy);
  let wide = mix(1.0, 1.75, anisotropy);
  let stretch = mix(wide, narrow, alignment * alignment);
  return clamp(rou * stretch, 0.04, 1.0);
}
fn evalPBR(
  alb: vec3f,
  met: f32,
  rou: f32,
  N: vec3f,
  V: vec3f,
  L: vec3f,
  lc: vec3f,
  anisoDir: vec3f,
  anisotropyStrength: f32,
) -> vec3f {
  let H = normalize(V + L);
  let ndl = max(dot(N, L), 0);
  let ndv = max(dot(N, V), 0.001);
  let ndh = max(dot(N, H), 0);
  let vdh = max(dot(V, H), 0);
  let shapedRoughness = applyAnisotropicRoughness(rou, N, H, anisoDir, anisotropyStrength);
  let f0 = mix(vec3f(0.04), alb, met);
  let F = fSchlick(vdh, f0);
  let D = dGGX(ndh, shapedRoughness);
  let G = gSmith(ndv, ndl, shapedRoughness);
  let spec = (D * G * F) / max(4 * ndv * ndl, 0.001);
  let kD = (vec3f(1) - F) * (1 - met);
  return (kD * alb / PI + spec) * lc * ndl;
}
fn evalClearCoat(clearCoatFactor: f32, clearCoatRoughness: f32, N: vec3f, V: vec3f, L: vec3f, lc: vec3f) -> vec3f {
  let H = normalize(V + L);
  let ndl = max(dot(N, L), 0.0);
  let ndv = max(dot(N, V), 0.001);
  let ndh = max(dot(N, H), 0.0);
  let vdh = max(dot(V, H), 0.0);
  let coatFactor = clamp(clearCoatFactor, 0.0, 2.0);
  let coatRoughness = clamp(clearCoatRoughness * clearCoatRoughness, 0.015, 1.0);
  let F = fSchlick(vdh, vec3f(0.06));
  let D = dGGX(ndh, coatRoughness);
  let G = gSmith(ndv, ndl, coatRoughness);
  let coatSpec = (D * G * F) / max(4.0 * ndv * ndl, 0.001);
  return coatSpec * lc * ndl * coatFactor * 1.4;
}

fn sampleEnvironment(rayDir: vec3f, origin: vec3f, keyDir: vec3f, sunStrength: f32) -> vec3f {
  if (frame.skyHorizonFogInfluence < 0.0) {
    return vec3f(0.0);
  }
  let horizon = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  var sky = mix(frame.skyColorBelowHorizon, frame.skyColorAboveHorizon, horizon);
  let cp = rayDir.x * 5.5 + rayDir.z * 4.5 + origin.x * 0.22 + origin.z * 0.17 + frame.time * 0.08;
  let cloud = sin(cp) * 0.5 + 0.5;
  sky = sky + vec3f(cloud * 0.025, cloud * 0.018, cloud * 0.012);

  let ground = mix(vec3f(0.02, 0.022, 0.024), vec3f(0.08, 0.085, 0.09), clamp(-rayDir.y * 0.9, 0.0, 1.0)) + vec3f(frame.skyGroundLift, frame.skyGroundLift, frame.skyGroundLift);
  var env = mix(ground, sky, smoothstep(frame.skyHorizonBlendStart, frame.skyHorizonBlendEnd, rayDir.y));

  let sunExponent = 220.0 / max(0.05, frame.keyLightSourceSize);
  let sunCos = max(dot(rayDir, keyDir), 0.0);
  let hardDisk = step(pow(0.5, 1.0 / sunExponent), sunCos);
  let softDisk = pow(sunCos, sunExponent);
  let edgeSoftness = clamp(frame.keyLightSourceEdgeSoftness, 0.0, 1.0);
  let sunAmount = mix(hardDisk, softDisk, edgeSoftness) * step(0.5, frame.keyLightSourceVisible);
  env = env + vec3f(1.2, 1.05, 0.9) * sunAmount * 1.3 * max(0.0, sunStrength);

  if (frame.fogEnabled > 0.5) {
    env = mix(env, frame.skyHorizonFogColor, clamp((1.0 - horizon) * frame.skyHorizonFogInfluence, 0.0, 1.0));
  }
  return env;
}

fn computeShadowMapVisibility(worldPos: vec3f) -> f32 {
  let rel = worldPos - shadowMap.originMaxX.xyz;
  let lx = dot(rel, shadowMap.rightMinX.xyz);
  let ly = dot(rel, shadowMap.upMinY.xyz);
  let lz = dot(rel, shadowMap.forwardNear.xyz);
  let minX = shadowMap.rightMinX.w;
  let minY = shadowMap.upMinY.w;
  let nearZ = shadowMap.forwardNear.w;
  let maxX = shadowMap.originMaxX.w;
  let maxY = shadowMap.maxYFarModeStrength.x;
  let farZ = shadowMap.maxYFarModeStrength.y;
  let extentX = max(0.0001, maxX - minX);
  let extentY = max(0.0001, maxY - minY);
  let extentZ = max(0.0001, farZ - nearZ);
  let u = clamp((lx - minX) / extentX, 0.0, 1.0);
  let v = clamp((ly - minY) / extentY, 0.0, 1.0);
  let depth = clamp((lz - nearZ) / extentZ, 0.0, 1.0);
  let bias = max(0.0, shadowMap.params.x);
  let softness = max(0.0, shadowMap.params.y);
  // Kernel radius sourced from config.shadows.filter: 0 = hard (1 tap),
  // 1 = pcf-3x3 (9 taps), 2 = pcf-5x5 (25 taps). Softness scales the
  // per-tap spacing in texels to widen or tighten the filter kernel.
  let kernelRadius = i32(round(clamp(shadowMap.params.w, 0.0, 3.0)));
  let dims = textureDimensions(shadowMapTexture);
  let dimX = max(1, i32(dims.x));
  let dimY = max(1, i32(dims.y));
  let baseX = clamp(i32(floor(u * f32(dimX))), 0, dimX - 1);
  let baseY = clamp(i32(floor(v * f32(dimY))), 0, dimY - 1);
  let stepTexels = max(1.0, softness);
  let threshold = depth - bias;
  var visibility = 0.0;
  var count = 0.0;
  for (var yy = -kernelRadius; yy <= kernelRadius; yy = yy + 1) {
    for (var xx = -kernelRadius; xx <= kernelRadius; xx = xx + 1) {
      let ox = clamp(baseX + i32(round(f32(xx) * stepTexels)), 0, dimX - 1);
      let oy = clamp(baseY + i32(round(f32(yy) * stepTexels)), 0, dimY - 1);
      visibility = visibility + select(0.0, 1.0, textureLoad(shadowMapTexture, vec2i(ox, oy), 0) >= threshold);
      count = count + 1.0;
    }
  }
  return visibility / max(1.0, count);
}

struct SceneOut {
  @location(0) hdr: vec4f, @location(1) normal: vec4f, @location(2) matBuf: vec4f, @location(3) emissiveBuf: vec4f,
}
@fragment fn fsMain(in: VsOut, @builtin(front_facing) ff: bool) -> SceneOut {
  let textureUv = in.uv * material.uvScaleOffset.xy + material.uvScaleOffset.zw;
  var N = safeNormalize3(in.worldNormal, vec3f(0.0, 1.0, 0.0));
  var coatN = N;
  if (material.twoSided > 0.5 && !ff) {
    N = -N;
    coatN = -coatN;
  }
  let rawTangent = safeNormalize3(in.worldTangent, vec3f(1.0, 0.0, 0.0));
  let tangent = safeNormalize3(rawTangent - N * dot(rawTangent, N), vec3f(1.0, 0.0, 0.0));
  let bitangent = safeNormalize3(cross(N, tangent) * in.tangentSign, vec3f(0.0, 0.0, 1.0));
  let useNormalMap = clamp(material.shadowFlags.z, 0.0, 1.0);
  let sampledNormal = textureSample(normalTex, baseColorSamp, textureUv).xyz * 2.0 - vec3f(1.0);
  let mappedNormal = safeNormalize3(
    tangent * sampledNormal.x + bitangent * sampledNormal.y + N * sampledNormal.z,
    N,
  );
  N = safeNormalize3(mix(N, mappedNormal, step(0.5, useNormalMap)), N);

  let V = safeNormalize3(frame.cameraPosition - in.worldPos, vec3f(0.0, 0.0, 1.0));
  let baseSample = textureSample(baseColorTex, baseColorSamp, textureUv);
  let ormSample = textureSample(ormTex, baseColorSamp, textureUv).rgb;
  let aoSample = textureSample(aoTex, baseColorSamp, textureUv).r;
  let rmSample = textureSample(rmTex, baseColorSamp, textureUv).rg;
  let roughnessSample = textureSample(roughnessTex, baseColorSamp, textureUv).r;
  let metallicSample = textureSample(metallicTex, baseColorSamp, textureUv).r;
  let anisotropySample = textureSample(anisotropyTex, baseColorSamp, textureUv).rgb;
  let emissiveSample = textureSample(emissiveTex, baseColorSamp, textureUv).rgb;
  let alb = material.baseColor.rgb * baseSample.rgb;
  let alpha = material.baseColor.a * baseSample.a;
  let ao = clamp(ormSample.r * aoSample, 0.0, 1.0);
  let met = clamp(material.metallic * ormSample.b * rmSample.y * metallicSample, 0.0, 1.0);
  let rou = max(material.roughness * ormSample.g * rmSample.x * roughnessSample, 0.04);
  let clearCoatFactor = clamp(material.extensionParams.x, 0.0, 2.0);
  let clearCoatRoughness = clamp(material.extensionParams.y, 0.0, 1.0);
  let anisotropyStrength = clamp(material.extensionParams.z * anisotropySample.b, 0.0, 1.0);
  let anisotropyRotation = material.extensionParams.w;
  let baseAnisoDirection = vec2f(cos(anisotropyRotation), sin(anisotropyRotation));
  let anisotropyTextureDirection = anisotropySample.rg * 2.0 - vec2f(1.0);
  let anisotropyDirection2d = safeNormalize2(
    mix(baseAnisoDirection, anisotropyTextureDirection, clamp(length(anisotropyTextureDirection), 0.0, 1.0)),
    vec2f(1.0, 0.0),
  );
  let anisotropyDirection = safeNormalize3(
    tangent * anisotropyDirection2d.x + bitangent * anisotropyDirection2d.y,
    tangent,
  );

  let directionalLightingScale = max(0.0, frame.directionalLightingEnabled);
  let kd = safeNormalize3(frame.keyLightDir, vec3f(0.0, 1.0, 0.0));
  let fd = normalize(vec3f(0.2,0.7,0.35));
  let fillStrength = max(0.0, frame.globalIllumination.x);
  let ambientStrength = max(0.0, frame.globalIllumination.y);
  let envSpecStrength = max(0.0, frame.globalIllumination.z);
  let shadowMinVisibility = clamp(frame.globalIllumination.w, 0.0, 1.0);
  var rad = vec3f(0);
  rad += evalPBR(alb, met, rou, N, V, kd, frame.keyLightColor * directionalLightingScale, anisotropyDirection, anisotropyStrength);
  rad += evalPBR(alb, met, rou, N, V, fd, vec3f(0.35,0.38,0.45) * directionalLightingScale * fillStrength, anisotropyDirection, anisotropyStrength);
  rad += evalClearCoat(clearCoatFactor, clearCoatRoughness, coatN, V, kd, frame.keyLightColor * directionalLightingScale);
  rad += evalClearCoat(clearCoatFactor, clearCoatRoughness, coatN, V, fd, vec3f(0.35,0.38,0.45) * directionalLightingScale * fillStrength);

  let clustersX = max(1, i32(clusterInfo.params0.x));
  let clustersY = max(1, i32(clusterInfo.params0.y));
  let clustersZ = max(1, i32(clusterInfo.params0.z));
  let maxLightsPerCluster = max(1, i32(clusterInfo.params0.w));
  let tileSizeX = max(1.0, clusterInfo.params1.z);
  let tileSizeY = max(1.0, clusterInfo.params1.w);
  let clusterX = clamp(i32(in.clipPos.x / tileSizeX), 0, clustersX - 1);
  let clusterY = clamp(i32(in.clipPos.y / tileSizeY), 0, clustersY - 1);
  let clusterNear = max(0.0001, clusterInfo.params1.x);
  let clusterFar = max(clusterNear + 0.0001, clusterInfo.params1.y);
  let forwardDepth = clamp(dot(in.worldPos - frame.cameraPosition, frame.cameraForward), clusterNear, clusterFar);
  let linearNormalized = (forwardDepth - clusterNear) / max(0.0001, clusterFar - clusterNear);
  let logNormalized = (log(forwardDepth) - log(clusterNear)) / max(0.0001, log(clusterFar) - log(clusterNear));
  let hybridDepth = linearNormalized * 0.25 + logNormalized * 0.75;
  let clusterZ = clamp(i32(floor(hybridDepth * f32(clustersZ))), 0, clustersZ - 1);
  let clusterIndex = clusterX + clusterY * clustersX + clusterZ * clustersX * clustersY;
  let clusterRecord = clusterRecords.records[u32(clusterIndex)];
  let clusterOffset = i32(clusterRecord.x);
  let clusterLightCount = min(i32(clusterRecord.y), maxLightsPerCluster);
  let pointLightCount = i32(clamp(pointLights.data[0].x, 0.0, f32(${MAX_DYNAMIC_POINT_LIGHTS})));
  for (var ci = 0; ci < ${MAX_DYNAMIC_POINT_LIGHTS}; ci = ci + 1) {
    if (ci >= clusterLightCount) {
      break;
    }
    let lightIndex = i32(clusterLightIndices.indices[u32(clusterOffset + ci)]);
    if (lightIndex < 0 || lightIndex >= pointLightCount) {
      continue;
    }
    let posRange = pointLights.data[lightIndex * 4 + 1];
    let colorIntensity = pointLights.data[lightIndex * 4 + 2];
    let lightParams0 = pointLights.data[lightIndex * 4 + 3];
    let lightParams1 = pointLights.data[lightIndex * 4 + 4];
    let toLight = posRange.xyz - in.worldPos;
    let distanceToLight = length(toLight);
    let packedRange = posRange.w;
    let pointLightCastsShadows = packedRange > 0.0;
    let range = max(0.001, abs(packedRange));
    if (distanceToLight >= range) {
      continue;
    }
    let L = toLight / max(0.0001, distanceToLight);
    let normalizedDistance = distanceToLight / range;
    let falloff = clamp(1.0 - normalizedDistance, 0.0, 1.0);
    let attenuationCore = (falloff * falloff) / (0.35 + normalizedDistance * normalizedDistance * 2.2);
    let attenuationEdgeSoftness = clamp(lightParams0.x, 0.1, 0.95);
    let edgeSoftness = 1.0 - smoothstep(attenuationEdgeSoftness, 1.0, normalizedDistance);
    let lightTypeEncoded = i32(round(lightParams0.y));
    let shadowTechnique = select(0, 1, lightTypeEncoded >= 10);
    let lightType = lightTypeEncoded - shadowTechnique * 10;
    var typeAttenuation = 1.0;
    if (lightType == 1) {
      let innerConeCos = clamp(lightParams0.z, -1.0, 1.0);
      let outerConeCos = clamp(lightParams0.w, -1.0, innerConeCos);
      let lightDirection = normalize(lightParams1.xyz);
      let cosTheta = dot(normalize(-L), lightDirection);
      typeAttenuation *= smoothstep(outerConeCos, innerConeCos, cosTheta);
    } else if (lightType == 2) {
      let areaNormal = normalize(lightParams1.xyz);
      let areaFacing = clamp(dot(normalize(-L), areaNormal), 0.0, 1.0);
      let areaSize = max(0.001, lightParams0.z);
      let areaSpread = clamp(areaSize / (areaSize + distanceToLight), 0.0, 1.0);
      typeAttenuation *= mix(0.35, 1.0, areaFacing) * mix(0.6, 1.0, areaSpread);
    }
    let attenuation = attenuationCore * edgeSoftness * typeAttenuation;
    var lightRadiance = colorIntensity.xyz * max(0.0, colorIntensity.w) * attenuation * 2.2;
    if (frame.shadowsEnabled > 0.5 && material.shadowFlags.x > 0.5 && pointLightCastsShadows) {
      var pointShadowOcclusion = 0.0;
      let shadowSoftness = clamp(lightParams0.x, 0.1, 0.95);
      let spotDirection = normalize(lightParams1.xyz);
      let spotOuterConeCos = clamp(lightParams0.w, -1.0, 1.0);
      let areaSize = max(0.001, lightParams0.z);
      for (var si = 0; si < ${MAX_SHADOW_CASTERS}; si = si + 1) {
        let caster = shadowCasters.casters[si];
        let radius = caster.w;
        if (radius <= 0.0001) {
          continue;
        }
        if (shadowTechnique == 1 && lightType == 1) {
          let casterFromLight = normalize(caster.xyz - posRange.xyz);
          if (dot(casterFromLight, spotDirection) < spotOuterConeCos) {
            continue;
          }
        }
        let toCaster = caster.xyz - in.worldPos;
        let projection = dot(toCaster, L);
        if (projection <= 0.0 || projection >= distanceToLight) {
          continue;
        }
        let closest = toCaster - L * projection;
        let distanceSq = dot(closest, closest);
        let radiusSq = radius * radius;
        if (distanceSq < radiusSq) {
          var blocker = 1.0 - smoothstep(0.0, radiusSq, distanceSq);
          if (shadowTechnique == 1) {
            let softnessScale = mix(0.65, 1.5, shadowSoftness);
            blocker = 1.0 - smoothstep(0.0, radiusSq * softnessScale, distanceSq);
            if (lightType == 2) {
              let penumbra = clamp((distanceToLight - projection) / max(0.001, projection), 0.0, 1.0);
              let penumbraSoftening = clamp(areaSize * penumbra / (areaSize + 1.0), 0.0, 1.0);
              blocker *= mix(1.0, 0.35, penumbraSoftening);
            }
          }
          pointShadowOcclusion = max(pointShadowOcclusion, blocker);
        }
      }
      let pointShadowStrength = clamp(lightParams1.w, 0.0, 2.5);
      let pointShadowVisibility = 1.0 - clamp(pointShadowOcclusion * pointShadowStrength, 0.0, 1.0);
      lightRadiance *= max(0.02, pointShadowVisibility);
    }
    rad += evalPBR(alb, met, rou, N, V, L, lightRadiance, anisotropyDirection, anisotropyStrength);
    rad += evalClearCoat(clearCoatFactor, clearCoatRoughness, coatN, V, L, lightRadiance);
  }

  rad += alb * vec3f(0.05, 0.07, 0.11) * (1 - met) * ao * ambientStrength;

  let R = reflect(-V, N);
  let f0 = mix(vec3f(0.04), alb, met);
  let envF = fSchlick(max(dot(N, V), 0.0), f0);
  let envSpec = sampleEnvironment(R, frame.cameraPosition, kd, directionalLightingScale);
  let envStrength = mix(0.25, 1.0, met) * (1.0 - rou * 0.85) * mix(0.5, 1.0, ao) * envSpecStrength;
  rad += envSpec * envF * envStrength;
  let coatR = reflect(-V, coatN);
  let coatRoughness = clamp(clearCoatRoughness * clearCoatRoughness, 0.015, 1.0);
  let coatF = fSchlick(max(dot(coatN, V), 0.0), vec3f(0.06));
  let coatFactor = clamp(clearCoatFactor, 0.0, 2.0);
  let coatLayerF = mix(vec3f(0.18), coatF, 0.5) * coatFactor;
  rad *= clamp(vec3f(1.0) - coatF * min(coatFactor, 1.0) * 0.28, vec3f(0.4), vec3f(1.0));
  let coatEnvSpec = sampleEnvironment(coatR, frame.cameraPosition, kd, directionalLightingScale);
  let coatEnvStrength = (1.1 + coatFactor * 1.5) * (1.0 - coatRoughness * 0.8);
  rad += coatEnvSpec * coatLayerF * coatEnvStrength;

  let emissiveContribution = material.emissive * emissiveSample * material.emissiveIntensity;
  rad += emissiveContribution;

  if (frame.shadowsEnabled > 0.5 && material.shadowFlags.x > 0.5 && directionalLightingScale > 0.001) {
    let shadowMode = shadowMap.maxYFarModeStrength.z;
    if (shadowMode > 0.5) {
      let shadowVisibility = computeShadowMapVisibility(in.worldPos);
      let shadowStrength = clamp(shadowMap.maxYFarModeStrength.w, 0.0, 1.0);
      rad *= max(shadowMinVisibility, mix(1.0, shadowVisibility, shadowStrength));
    } else {
    var shadowOcclusion = 0.0;
    for (var i = 0; i < ${MAX_SHADOW_CASTERS}; i = i + 1) {
      let caster = shadowCasters.casters[i];
      let radius = caster.w;
      if (radius <= 0.0001) {
        continue;
      }
      if (frame.shadowReceiverHeight > -900.0 && caster.y <= frame.shadowReceiverHeight + 0.02) {
        continue;
      }
      let toCaster = caster.xyz - in.worldPos;
      let t = dot(toCaster, kd);
      if (t <= 0.0) {
        continue;
      }
      let closest = toCaster - kd * t;
      let distanceSq = dot(closest, closest);
      let radiusSq = radius * radius;
      if (distanceSq < radiusSq) {
        let thickness = clamp((radiusSq - distanceSq) / max(radiusSq, 0.0001), 0.0, 1.0);
        let softness = smoothstep(0.0, radius * 2.5, t);
        shadowOcclusion = max(shadowOcclusion, thickness * softness);
      }
    }

    var receiverMask = 1.0;
    if (frame.shadowReceiverHeight > -900.0) {
      let receiverDistance = abs(in.worldPos.y - frame.shadowReceiverHeight);
      let band = max(0.01, frame.shadowReceiverBand);
      let onReceiver = 1.0 - smoothstep(band, band * 2.5, receiverDistance);
      let upFacing = smoothstep(0.25, 0.75, N.y);
      receiverMask = onReceiver * upFacing;
    }
    shadowOcclusion *= receiverMask;

    let ndl = clamp(dot(N, kd), 0.0, 1.0);
    let baseVisibility = mix(0.58, 1.0, smoothstep(0.05, 0.65, ndl));
    let occlusionVisibility = 1.0 - shadowOcclusion * 0.75;
    rad *= max(0.2, baseVisibility * occlusionVisibility);
    }
  }

  let dist = length(frame.cameraPosition - in.worldPos);
  if (frame.fogEnabled > 0.5) {
    let dr = max(0.001, frame.fogEndDistance - frame.fogStartDistance);
    let df = clamp((dist - frame.fogStartDistance)/dr, 0, 1);
    let dd = 1.0 - exp(-dist * max(0.0, frame.fogDensity));
    let hf = select(1.0, exp(-max(0.0, in.worldPos.y) * frame.fogHeightFalloff), frame.fogHeightFalloff > 0);
    rad = mix(rad, frame.fogColor, clamp(df * dd * hf, 0, 1));
  }

  let ld = clamp(dist / frame.cameraFar, 0, 1);
  let refractionStrength = clamp(material.refractionParams.x, 0.0, 2.0);
  let refractionIor = clamp(material.refractionParams.y, 1.0, 2.5);
  let refractionSteps = clamp(material.refractionParams.z, 1.0, ${REFRACTION_MARCH_STEPS_MAX_F});
  let refractionDepthBias = clamp(material.refractionParams.w, 0.0005, 0.04);
  let transmission = select(0.0, clamp(1.0 - alpha, 0.0, 1.0), material.transparent > 0.5) * refractionStrength;
  let iorQ = u32(round(clamp((refractionIor - 1.0) / 1.5, 0.0, 1.0) * 127.0));
  let stepsQ = u32(round(clamp((refractionSteps - 1.0) / (${REFRACTION_MARCH_STEPS_MAX_F} - 1.0), 0.0, 1.0) * 31.0));
  let biasQ = u32(round(clamp((refractionDepthBias - 0.0005) / 0.0395, 0.0, 1.0) * 255.0));
  let packedRefraction = f32(iorQ + (stepsQ << 7u) + (biasQ << 12u)) / 1048575.0;

  var o: SceneOut;
  // Replace NaN/Inf with 0 so bloom can't smear garbage into wide black blocks.
  let safeRad = select(vec3f(0.0), rad, all(rad < vec3f(1e10)) & all(rad > vec3f(-1e10)));
  let safeEmissive = select(vec3f(0.0), emissiveContribution, all(emissiveContribution < vec3f(1e10)) & all(emissiveContribution > vec3f(-1e10)));
  o.hdr = vec4f(safeRad, alpha);
  o.normal = vec4f(N * 0.5 + vec3f(0.5), transmission);
  o.matBuf = vec4f(packedRefraction, ld, rou, met);
  o.emissiveBuf = vec4f(safeEmissive * alpha, alpha);
  return o;
}
`;

const SCENE_INSTANCED_SHADER = /* wgsl */ `
${SCENE_UNIFORMS_WGSL}
struct ShadowCasterUniforms {
  casters: array<vec4f, ${MAX_SHADOW_CASTERS}>,
}
@group(0) @binding(1) var<uniform> shadowCasters: ShadowCasterUniforms;

struct PointLightUniforms {
  data: array<vec4f, ${1 + MAX_DYNAMIC_POINT_LIGHTS * 4}>,
}
@group(0) @binding(2) var<uniform> pointLights: PointLightUniforms;

struct ClusterUniforms {
  params0: vec4f,
  params1: vec4f,
}
@group(0) @binding(3) var<uniform> clusterInfo: ClusterUniforms;

struct ClusterRecordBuffer {
  records: array<vec2u>,
}
@group(0) @binding(4) var<storage, read> clusterRecords: ClusterRecordBuffer;

struct ClusterLightIndexBuffer {
  indices: array<u32>,
}
@group(0) @binding(5) var<storage, read> clusterLightIndices: ClusterLightIndexBuffer;

struct ShadowMapUniforms {
  rightMinX: vec4f,
  upMinY: vec4f,
  forwardNear: vec4f,
  originMaxX: vec4f,
  maxYFarModeStrength: vec4f,
  params: vec4f,
}
@group(0) @binding(6) var<uniform> shadowMap: ShadowMapUniforms;
@group(0) @binding(7) var shadowMapTexture: texture_depth_2d;

struct MaterialUniforms {
  baseColor: vec4f,
  uvScaleOffset: vec4f,
  emissive: vec3f, emissiveIntensity: f32,
  metallic: f32, roughness: f32, twoSided: f32, transparent: f32,
  shadowFlags: vec4f,
  extensionParams: vec4f,
  refractionParams: vec4f,
}
struct InstancedMaterialRecord {
  baseColor: vec4f,
  uvScaleOffset: vec4f,
  emissive: vec4f,
  pbrFlags: vec4f,
  shadowFlags: vec4f,
  extensionParams: vec4f,
  refractionParams: vec4f,
}
struct InstancedMaterialTable {
  records: array<InstancedMaterialRecord>,
}
@group(1) @binding(0) var<uniform> material: MaterialUniforms;
@group(1) @binding(1) var baseColorTex: texture_2d_array<f32>;
@group(1) @binding(2) var baseColorSamp: sampler;
@group(1) @binding(3) var normalTex: texture_2d<f32>;
@group(1) @binding(4) var ormTex: texture_2d<f32>;
@group(1) @binding(5) var aoTex: texture_2d<f32>;
@group(1) @binding(6) var rmTex: texture_2d<f32>;
@group(1) @binding(7) var roughnessTex: texture_2d<f32>;
@group(1) @binding(8) var metallicTex: texture_2d<f32>;
@group(1) @binding(9) var anisotropyTex: texture_2d<f32>;
@group(1) @binding(10) var emissiveTex: texture_2d<f32>;
@group(1) @binding(11) var<storage, read> instancedMaterialTable: InstancedMaterialTable;
struct RigPaletteBuffer {
  data: array<vec4f>,
}
@group(1) @binding(12) var<storage, read> rigPalette: RigPaletteBuffer;

struct VsOut {
  @builtin(position) clipPos: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) uv: vec2f,
  @location(3) worldTangent: vec3f,
  @location(4) tangentSign: f32,
  @location(5) instanceCustom0: vec4f,
  @location(6) instanceCustom1: vec4f,
  @location(7) instanceMaterialIndex: f32,
}
fn computeNormalMatrix(model: mat4x4f) -> mat3x3f {
  let linear = mat3x3f(model[0].xyz, model[1].xyz, model[2].xyz);
  let c0 = linear[0];
  let c1 = linear[1];
  let c2 = linear[2];
  let r0 = cross(c1, c2);
  let r1 = cross(c2, c0);
  let r2 = cross(c0, c1);
  let det = dot(c0, r0);
  if (abs(det) < 1e-8) {
    return linear;
  }
  let invDet = 1.0 / det;
  // (r0, r1, r2) are the rows of inverse(M); building them as columns yields inverse-transpose(M).
  return mat3x3f(r0 * invDet, r1 * invDet, r2 * invDet);
}

fn loadRigPaletteMatrix(matrixIndex: u32) -> mat4x4f {
  let base = matrixIndex * 4u;
  return mat4x4f(
    rigPalette.data[base + 0u],
    rigPalette.data[base + 1u],
    rigPalette.data[base + 2u],
    rigPalette.data[base + 3u],
  );
}

@vertex fn vsMain(
  @location(0) pos: vec3f, @location(1) norm: vec3f,
  @location(2) uv: vec2f,  @location(3) tangent: vec4f,
  @location(4) model0: vec4f, @location(5) model1: vec4f,
  @location(6) model2: vec4f, @location(7) model3: vec4f,
  @location(8) instanceCustom0: vec4f,
  @location(9) instanceCustom1: vec4f,
  @location(10) instanceMaterialIndex: f32,
) -> VsOut {
  let model = mat4x4f(model0, model1, model2, model3);
  let wp4 = model * vec4f(pos, 1.0);
  let wp = wp4.xyz;
  let normalMatrix = computeNormalMatrix(model);
  let nWorld = normalMatrix * norm;
  let nLenSq = dot(nWorld, nWorld);
  let wn = select(vec3f(0.0, 1.0, 0.0), nWorld * inverseSqrt(max(nLenSq, 1e-12)), nLenSq > 1e-8);
  let tWorld = (model * vec4f(tangent.xyz, 0.0)).xyz;
  let tLenSq = dot(tWorld, tWorld);
  let wt = select(vec3f(1.0, 0.0, 0.0), tWorld * inverseSqrt(max(tLenSq, 1e-12)), tLenSq > 1e-8);

  let r = frame.cameraRight;
  let u = frame.cameraUp;
  let f = frame.cameraForward;
  let e = frame.cameraPosition;
  let vx = vec4f(r.x, u.x, -f.x, 0);
  let vy = vec4f(r.y, u.y, -f.y, 0);
  let vz = vec4f(r.z, u.z, -f.z, 0);
  let vw = vec4f(-dot(r, e), -dot(u, e), dot(f, e), 1);
  let view = mat4x4f(vx, vy, vz, vw);
  let vp4 = view * wp4;

  let near = frame.cameraNear; let far = frame.cameraFar;
  let fv = 1.0 / tan(frame.cameraFovY * 0.5);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let rInv = 1.0 / (near - far);
  let clip = vec4f(vp4.x * fv / aspect, vp4.y * fv, vp4.z * far * rInv + far * near * rInv, -vp4.z);

  var o: VsOut;
  o.clipPos = clip;
  o.worldPos = wp;
  o.worldNormal = wn;
  o.uv = uv;
  o.worldTangent = wt;
  o.tangentSign = tangent.w;
  o.instanceCustom0 = instanceCustom0;
  o.instanceCustom1 = instanceCustom1;
  o.instanceMaterialIndex = instanceMaterialIndex;
  return o;
}

@vertex fn vsMainRigged(
  @location(0) pos: vec3f, @location(1) norm: vec3f,
  @location(2) uv: vec2f,  @location(3) tangent: vec4f,
  @location(13) jointIndices: vec4u,
  @location(14) jointWeights: vec4f,
  @location(4) model0: vec4f, @location(5) model1: vec4f,
  @location(6) model2: vec4f, @location(7) model3: vec4f,
  @location(8) instanceCustom0: vec4f,
  @location(9) instanceCustom1: vec4f,
  @location(10) instanceMaterialIndex: f32,
  @location(11) instanceRig0: vec4f,
  @location(12) instanceRig1: vec4f,
) -> VsOut {
  let model = mat4x4f(model0, model1, model2, model3);
  let paletteOffset = u32(max(0.0, instanceRig0.w));
  let jointCount = u32(max(0.0, instanceRig1.x));
  var localPosition = pos;
  var localNormal = norm;
  var localTangent = tangent.xyz;

  if (jointCount > 0u) {
    let weights = max(jointWeights, vec4f(0.0));
    let weightSum = max(dot(weights, vec4f(1.0)), 0.0001);
    let normalizedWeights = weights / weightSum;

    var skinnedPosition = vec3f(0.0, 0.0, 0.0);
    var skinnedNormal = vec3f(0.0, 0.0, 0.0);
    var skinnedTangent = vec3f(0.0, 0.0, 0.0);

    let jointIndex0 = min(jointIndices.x, max(0u, jointCount - 1u));
    let jointIndex1 = min(jointIndices.y, max(0u, jointCount - 1u));
    let jointIndex2 = min(jointIndices.z, max(0u, jointCount - 1u));
    let jointIndex3 = min(jointIndices.w, max(0u, jointCount - 1u));

    let matrix0 = loadRigPaletteMatrix(paletteOffset + jointIndex0);
    let matrix1 = loadRigPaletteMatrix(paletteOffset + jointIndex1);
    let matrix2 = loadRigPaletteMatrix(paletteOffset + jointIndex2);
    let matrix3 = loadRigPaletteMatrix(paletteOffset + jointIndex3);

    let transformedPos0 = (matrix0 * vec4f(pos, 1.0)).xyz;
    let transformedPos1 = (matrix1 * vec4f(pos, 1.0)).xyz;
    let transformedPos2 = (matrix2 * vec4f(pos, 1.0)).xyz;
    let transformedPos3 = (matrix3 * vec4f(pos, 1.0)).xyz;
    skinnedPosition =
      transformedPos0 * normalizedWeights.x +
      transformedPos1 * normalizedWeights.y +
      transformedPos2 * normalizedWeights.z +
      transformedPos3 * normalizedWeights.w;

    let transformedNormal0 = (matrix0 * vec4f(norm, 0.0)).xyz;
    let transformedNormal1 = (matrix1 * vec4f(norm, 0.0)).xyz;
    let transformedNormal2 = (matrix2 * vec4f(norm, 0.0)).xyz;
    let transformedNormal3 = (matrix3 * vec4f(norm, 0.0)).xyz;
    skinnedNormal =
      transformedNormal0 * normalizedWeights.x +
      transformedNormal1 * normalizedWeights.y +
      transformedNormal2 * normalizedWeights.z +
      transformedNormal3 * normalizedWeights.w;

    let transformedTangent0 = (matrix0 * vec4f(tangent.xyz, 0.0)).xyz;
    let transformedTangent1 = (matrix1 * vec4f(tangent.xyz, 0.0)).xyz;
    let transformedTangent2 = (matrix2 * vec4f(tangent.xyz, 0.0)).xyz;
    let transformedTangent3 = (matrix3 * vec4f(tangent.xyz, 0.0)).xyz;
    skinnedTangent =
      transformedTangent0 * normalizedWeights.x +
      transformedTangent1 * normalizedWeights.y +
      transformedTangent2 * normalizedWeights.z +
      transformedTangent3 * normalizedWeights.w;

    localPosition = skinnedPosition;
    localNormal = skinnedNormal;
    localTangent = skinnedTangent;
  }

  let wp4 = model * vec4f(localPosition, 1.0);
  let wp = wp4.xyz;
  let normalMatrix = computeNormalMatrix(model);
  let nWorld = normalMatrix * localNormal;
  let nLenSq = dot(nWorld, nWorld);
  let wn = select(vec3f(0.0, 1.0, 0.0), nWorld * inverseSqrt(max(nLenSq, 1e-12)), nLenSq > 1e-8);
  let tWorld = (model * vec4f(localTangent, 0.0)).xyz;
  let tLenSq = dot(tWorld, tWorld);
  let wt = select(vec3f(1.0, 0.0, 0.0), tWorld * inverseSqrt(max(tLenSq, 1e-12)), tLenSq > 1e-8);

  let r = frame.cameraRight;
  let u = frame.cameraUp;
  let f = frame.cameraForward;
  let e = frame.cameraPosition;
  let vx = vec4f(r.x, u.x, -f.x, 0);
  let vy = vec4f(r.y, u.y, -f.y, 0);
  let vz = vec4f(r.z, u.z, -f.z, 0);
  let vw = vec4f(-dot(r, e), -dot(u, e), dot(f, e), 1);
  let view = mat4x4f(vx, vy, vz, vw);
  let vp4 = view * wp4;

  let near = frame.cameraNear;
  let far = frame.cameraFar;
  let fv = 1.0 / tan(frame.cameraFovY * 0.5);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let rInv = 1.0 / (near - far);
  let clip = vec4f(vp4.x * fv / aspect, vp4.y * fv, vp4.z * far * rInv + far * near * rInv, -vp4.z);

  var o: VsOut;
  o.clipPos = clip;
  o.worldPos = wp;
  o.worldNormal = wn;
  o.uv = uv;
  o.worldTangent = wt;
  o.tangentSign = tangent.w;
  o.instanceCustom0 = instanceCustom0;
  o.instanceCustom1 = instanceCustom1;
  o.instanceMaterialIndex = instanceMaterialIndex;
  return o;
}

const PI: f32 = 3.14159265;
fn dGGX(NdotH: f32, r: f32) -> f32 {
  let a2 = r * r * r * r;
  let d = NdotH * NdotH * (a2 - 1) + 1;
  return a2 / (PI * d * d);
}
fn gSchlick(NdotV: f32, r: f32) -> f32 {
  let k = (r + 1) * (r + 1) / 8;
  return NdotV / (NdotV * (1 - k) + k);
}
fn gSmith(ndv: f32, ndl: f32, r: f32) -> f32 {
  return gSchlick(ndv, r) * gSchlick(ndl, r);
}
fn fSchlick(cos: f32, f0: vec3f) -> vec3f {
  return f0 + (vec3f(1) - f0) * pow(clamp(1 - cos, 0, 1), 5);
}
fn safeNormalize2(v: vec2f, fallback: vec2f) -> vec2f {
  let lenSq = dot(v, v);
  if (!(lenSq > 1e-8)) {
    return fallback;
  }
  return v * inverseSqrt(lenSq);
}
fn safeNormalize3(v: vec3f, fallback: vec3f) -> vec3f {
  let lenSq = dot(v, v);
  if (!(lenSq > 1e-8)) {
    return fallback;
  }
  return v * inverseSqrt(lenSq);
}
fn applyAnisotropicRoughness(rou: f32, N: vec3f, H: vec3f, anisoDir: vec3f, anisotropyStrength: f32) -> f32 {
  let tangentHalf = H - N * dot(H, N);
  let tangentHalfLength = length(tangentHalf);
  if (tangentHalfLength < 0.0001) {
    return clamp(rou, 0.04, 1.0);
  }
  let projectedHalf = tangentHalf / tangentHalfLength;
  let alignment = dot(projectedHalf, anisoDir);
  let anisotropy = clamp(anisotropyStrength, 0.0, 1.0);
  let narrow = mix(1.0, 0.42, anisotropy);
  let wide = mix(1.0, 1.75, anisotropy);
  let stretch = mix(wide, narrow, alignment * alignment);
  return clamp(rou * stretch, 0.04, 1.0);
}
fn evalPBR(
  alb: vec3f,
  met: f32,
  rou: f32,
  N: vec3f,
  V: vec3f,
  L: vec3f,
  lc: vec3f,
  anisoDir: vec3f,
  anisotropyStrength: f32,
) -> vec3f {
  let H = normalize(V + L);
  let ndl = max(dot(N, L), 0);
  let ndv = max(dot(N, V), 0.001);
  let ndh = max(dot(N, H), 0);
  let vdh = max(dot(V, H), 0);
  let shapedRoughness = applyAnisotropicRoughness(rou, N, H, anisoDir, anisotropyStrength);
  let f0 = mix(vec3f(0.04), alb, met);
  let F = fSchlick(vdh, f0);
  let D = dGGX(ndh, shapedRoughness);
  let G = gSmith(ndv, ndl, shapedRoughness);
  let spec = (D * G * F) / max(4 * ndv * ndl, 0.001);
  let kD = (vec3f(1) - F) * (1 - met);
  return (kD * alb / PI + spec) * lc * ndl;
}
fn evalClearCoat(clearCoatFactor: f32, clearCoatRoughness: f32, N: vec3f, V: vec3f, L: vec3f, lc: vec3f) -> vec3f {
  let H = normalize(V + L);
  let ndl = max(dot(N, L), 0.0);
  let ndv = max(dot(N, V), 0.001);
  let ndh = max(dot(N, H), 0.0);
  let vdh = max(dot(V, H), 0.0);
  let coatFactor = clamp(clearCoatFactor, 0.0, 2.0);
  let coatRoughness = clamp(clearCoatRoughness * clearCoatRoughness, 0.015, 1.0);
  let F = fSchlick(vdh, vec3f(0.06));
  let D = dGGX(ndh, coatRoughness);
  let G = gSmith(ndv, ndl, coatRoughness);
  let coatSpec = (D * G * F) / max(4.0 * ndv * ndl, 0.001);
  return coatSpec * lc * ndl * coatFactor * 1.4;
}

fn sampleEnvironment(rayDir: vec3f, origin: vec3f, keyDir: vec3f, sunStrength: f32) -> vec3f {
  if (frame.skyHorizonFogInfluence < 0.0) {
    return vec3f(0.0);
  }
  let horizon = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  var sky = mix(frame.skyColorBelowHorizon, frame.skyColorAboveHorizon, horizon);
  let cp = rayDir.x * 5.5 + rayDir.z * 4.5 + origin.x * 0.22 + origin.z * 0.17 + frame.time * 0.08;
  let cloud = sin(cp) * 0.5 + 0.5;
  sky = sky + vec3f(cloud * 0.025, cloud * 0.018, cloud * 0.012);

  let ground = mix(vec3f(0.02, 0.022, 0.024), vec3f(0.08, 0.085, 0.09), clamp(-rayDir.y * 0.9, 0.0, 1.0)) + vec3f(frame.skyGroundLift, frame.skyGroundLift, frame.skyGroundLift);
  var env = mix(ground, sky, smoothstep(frame.skyHorizonBlendStart, frame.skyHorizonBlendEnd, rayDir.y));

  let sunExponent = 220.0 / max(0.05, frame.keyLightSourceSize);
  let sunCos = max(dot(rayDir, keyDir), 0.0);
  let hardDisk = step(pow(0.5, 1.0 / sunExponent), sunCos);
  let softDisk = pow(sunCos, sunExponent);
  let edgeSoftness = clamp(frame.keyLightSourceEdgeSoftness, 0.0, 1.0);
  let sunAmount = mix(hardDisk, softDisk, edgeSoftness) * step(0.5, frame.keyLightSourceVisible);
  env = env + vec3f(1.2, 1.05, 0.9) * sunAmount * 1.3 * max(0.0, sunStrength);

  if (frame.fogEnabled > 0.5) {
    env = mix(env, frame.skyHorizonFogColor, clamp((1.0 - horizon) * frame.skyHorizonFogInfluence, 0.0, 1.0));
  }
  return env;
}

fn computeShadowMapVisibility(worldPos: vec3f) -> f32 {
  let rel = worldPos - shadowMap.originMaxX.xyz;
  let lx = dot(rel, shadowMap.rightMinX.xyz);
  let ly = dot(rel, shadowMap.upMinY.xyz);
  let lz = dot(rel, shadowMap.forwardNear.xyz);
  let minX = shadowMap.rightMinX.w;
  let minY = shadowMap.upMinY.w;
  let nearZ = shadowMap.forwardNear.w;
  let maxX = shadowMap.originMaxX.w;
  let maxY = shadowMap.maxYFarModeStrength.x;
  let farZ = shadowMap.maxYFarModeStrength.y;
  let extentX = max(0.0001, maxX - minX);
  let extentY = max(0.0001, maxY - minY);
  let extentZ = max(0.0001, farZ - nearZ);
  let u = clamp((lx - minX) / extentX, 0.0, 1.0);
  let v = clamp((ly - minY) / extentY, 0.0, 1.0);
  let depth = clamp((lz - nearZ) / extentZ, 0.0, 1.0);
  let bias = max(0.0, shadowMap.params.x);
  let softness = max(0.0, shadowMap.params.y);
  // Kernel radius sourced from config.shadows.filter: 0 = hard (1 tap),
  // 1 = pcf-3x3 (9 taps), 2 = pcf-5x5 (25 taps). Softness scales the
  // per-tap spacing in texels to widen or tighten the filter kernel.
  let kernelRadius = i32(round(clamp(shadowMap.params.w, 0.0, 3.0)));
  let dims = textureDimensions(shadowMapTexture);
  let dimX = max(1, i32(dims.x));
  let dimY = max(1, i32(dims.y));
  let baseX = clamp(i32(floor(u * f32(dimX))), 0, dimX - 1);
  let baseY = clamp(i32(floor(v * f32(dimY))), 0, dimY - 1);
  let stepTexels = max(1.0, softness);
  let threshold = depth - bias;
  var visibility = 0.0;
  var count = 0.0;
  for (var yy = -kernelRadius; yy <= kernelRadius; yy = yy + 1) {
    for (var xx = -kernelRadius; xx <= kernelRadius; xx = xx + 1) {
      let ox = clamp(baseX + i32(round(f32(xx) * stepTexels)), 0, dimX - 1);
      let oy = clamp(baseY + i32(round(f32(yy) * stepTexels)), 0, dimY - 1);
      visibility = visibility + select(0.0, 1.0, textureLoad(shadowMapTexture, vec2i(ox, oy), 0) >= threshold);
      count = count + 1.0;
    }
  }
  return visibility / max(1.0, count);
}

struct SceneOut {
  @location(0) hdr: vec4f, @location(1) normal: vec4f, @location(2) matBuf: vec4f, @location(3) emissiveBuf: vec4f,
}
@fragment fn fsMain(in: VsOut, @builtin(front_facing) ff: bool) -> SceneOut {
  let materialCount = i32(arrayLength(&instancedMaterialTable.records));
  let clampedMaterialIndex = clamp(
    i32(round(in.instanceMaterialIndex)),
    0,
    max(0, materialCount - 1),
  );
  let instanceMaterial = instancedMaterialTable.records[u32(clampedMaterialIndex)];
  let effectiveBaseColor = material.baseColor * instanceMaterial.baseColor;
  let effectiveUvScale = material.uvScaleOffset.xy * instanceMaterial.uvScaleOffset.xy;
  let effectiveUvOffset = material.uvScaleOffset.zw + instanceMaterial.uvScaleOffset.zw;
  let effectiveEmissive = material.emissive * instanceMaterial.emissive.rgb;
  let effectiveEmissiveIntensity = material.emissiveIntensity * instanceMaterial.emissive.w;
  let effectiveMetallic = material.metallic * instanceMaterial.pbrFlags.x;
  let effectiveRoughness = material.roughness * instanceMaterial.pbrFlags.y;
  let effectiveTwoSided = max(material.twoSided, instanceMaterial.pbrFlags.z);
  let effectiveTransparent = max(material.transparent, instanceMaterial.pbrFlags.w);
  let effectiveReceivesShadows = max(material.shadowFlags.x, instanceMaterial.shadowFlags.x);
  let effectiveBaseColorLayer = max(0.0, material.shadowFlags.y + instanceMaterial.shadowFlags.y);
  let effectiveUseNormalMap = max(material.shadowFlags.z, instanceMaterial.shadowFlags.z);
  let effectiveClearCoatFactor = clamp(max(material.extensionParams.x, instanceMaterial.extensionParams.x), 0.0, 2.0);
  let effectiveClearCoatRoughness = clamp(max(material.extensionParams.y, instanceMaterial.extensionParams.y), 0.0, 1.0);
  let effectiveAnisotropyStrength = clamp(material.extensionParams.z * instanceMaterial.extensionParams.z, 0.0, 1.0);
  let effectiveAnisotropyRotation = material.extensionParams.w + instanceMaterial.extensionParams.w;
  let effectiveRefractionStrength = clamp(material.refractionParams.x * instanceMaterial.refractionParams.x, 0.0, 2.0);
  let effectiveIor = clamp(max(material.refractionParams.y, instanceMaterial.refractionParams.y), 1.0, 2.5);
  let effectiveRefractionSteps = clamp(max(material.refractionParams.z, instanceMaterial.refractionParams.z), 1.0, ${REFRACTION_MARCH_STEPS_MAX_F});
  let effectiveRefractionDepthBias = clamp(max(material.refractionParams.w, instanceMaterial.refractionParams.w), 0.0005, 0.04);

  let textureUv = in.uv * effectiveUvScale + effectiveUvOffset;
  var N = safeNormalize3(in.worldNormal, vec3f(0.0, 1.0, 0.0));
  var coatN = N;
  if (effectiveTwoSided > 0.5 && !ff) {
    N = -N;
    coatN = -coatN;
  }
  let rawTangent = safeNormalize3(in.worldTangent, vec3f(1.0, 0.0, 0.0));
  let tangent = safeNormalize3(rawTangent - N * dot(rawTangent, N), vec3f(1.0, 0.0, 0.0));
  let bitangent = safeNormalize3(cross(N, tangent) * in.tangentSign, vec3f(0.0, 0.0, 1.0));
  let sampledNormal = textureSample(normalTex, baseColorSamp, textureUv).xyz * 2.0 - vec3f(1.0);
  let mappedNormal = safeNormalize3(
    tangent * sampledNormal.x + bitangent * sampledNormal.y + N * sampledNormal.z,
    N,
  );
  N = safeNormalize3(mix(N, mappedNormal, step(0.5, clamp(effectiveUseNormalMap, 0.0, 1.0))), N);

  let V = safeNormalize3(frame.cameraPosition - in.worldPos, vec3f(0.0, 0.0, 1.0));
  let baseColorLayer = clamp(
    i32(round(effectiveBaseColorLayer)),
    0,
    max(0, i32(textureNumLayers(baseColorTex)) - 1),
  );
  let baseSample = textureSample(baseColorTex, baseColorSamp, textureUv, baseColorLayer);
  let ormSample = textureSample(ormTex, baseColorSamp, textureUv).rgb;
  let aoSample = textureSample(aoTex, baseColorSamp, textureUv).r;
  let rmSample = textureSample(rmTex, baseColorSamp, textureUv).rg;
  let roughnessSample = textureSample(roughnessTex, baseColorSamp, textureUv).r;
  let metallicSample = textureSample(metallicTex, baseColorSamp, textureUv).r;
  let anisotropySample = textureSample(anisotropyTex, baseColorSamp, textureUv).rgb;
  let emissiveSample = textureSample(emissiveTex, baseColorSamp, textureUv).rgb;
  let instanceTint = in.instanceCustom0;
  let instanceEmissiveTint = in.instanceCustom1;
  let alb = effectiveBaseColor.rgb * baseSample.rgb * instanceTint.rgb;
  let alpha = effectiveBaseColor.a * baseSample.a * instanceTint.a;
  let ao = clamp(ormSample.r * aoSample, 0.0, 1.0);
  let met = clamp(effectiveMetallic * ormSample.b * rmSample.y * metallicSample, 0.0, 1.0);
  let rou = max(effectiveRoughness * ormSample.g * rmSample.x * roughnessSample, 0.04);
  let anisotropyStrength = clamp(effectiveAnisotropyStrength * anisotropySample.b, 0.0, 1.0);
  let baseAnisoDirection = vec2f(cos(effectiveAnisotropyRotation), sin(effectiveAnisotropyRotation));
  let anisotropyTextureDirection = anisotropySample.rg * 2.0 - vec2f(1.0);
  let anisotropyDirection2d = safeNormalize2(
    mix(baseAnisoDirection, anisotropyTextureDirection, clamp(length(anisotropyTextureDirection), 0.0, 1.0)),
    vec2f(1.0, 0.0),
  );
  let anisotropyDirection = safeNormalize3(
    tangent * anisotropyDirection2d.x + bitangent * anisotropyDirection2d.y,
    tangent,
  );

  let directionalLightingScale = max(0.0, frame.directionalLightingEnabled);
  let kd = safeNormalize3(frame.keyLightDir, vec3f(0.0, 1.0, 0.0));
  let fd = normalize(vec3f(0.2,0.7,0.35));
  let fillStrength = max(0.0, frame.globalIllumination.x);
  let ambientStrength = max(0.0, frame.globalIllumination.y);
  let envSpecStrength = max(0.0, frame.globalIllumination.z);
  let shadowMinVisibility = clamp(frame.globalIllumination.w, 0.0, 1.0);
  var rad = vec3f(0);
  rad += evalPBR(alb, met, rou, N, V, kd, frame.keyLightColor * directionalLightingScale, anisotropyDirection, anisotropyStrength);
  rad += evalPBR(alb, met, rou, N, V, fd, vec3f(0.35,0.38,0.45) * directionalLightingScale * fillStrength, anisotropyDirection, anisotropyStrength);
  rad += evalClearCoat(effectiveClearCoatFactor, effectiveClearCoatRoughness, coatN, V, kd, frame.keyLightColor * directionalLightingScale);
  rad += evalClearCoat(effectiveClearCoatFactor, effectiveClearCoatRoughness, coatN, V, fd, vec3f(0.35,0.38,0.45) * directionalLightingScale * fillStrength);

  let clustersX = max(1, i32(clusterInfo.params0.x));
  let clustersY = max(1, i32(clusterInfo.params0.y));
  let clustersZ = max(1, i32(clusterInfo.params0.z));
  let maxLightsPerCluster = max(1, i32(clusterInfo.params0.w));
  let tileSizeX = max(1.0, clusterInfo.params1.z);
  let tileSizeY = max(1.0, clusterInfo.params1.w);
  let clusterX = clamp(i32(in.clipPos.x / tileSizeX), 0, clustersX - 1);
  let clusterY = clamp(i32(in.clipPos.y / tileSizeY), 0, clustersY - 1);
  let clusterNear = max(0.0001, clusterInfo.params1.x);
  let clusterFar = max(clusterNear + 0.0001, clusterInfo.params1.y);
  let forwardDepth = clamp(dot(in.worldPos - frame.cameraPosition, frame.cameraForward), clusterNear, clusterFar);
  let linearNormalized = (forwardDepth - clusterNear) / max(0.0001, clusterFar - clusterNear);
  let logNormalized = (log(forwardDepth) - log(clusterNear)) / max(0.0001, log(clusterFar) - log(clusterNear));
  let hybridDepth = linearNormalized * 0.25 + logNormalized * 0.75;
  let clusterZ = clamp(i32(floor(hybridDepth * f32(clustersZ))), 0, clustersZ - 1);
  let clusterIndex = clusterX + clusterY * clustersX + clusterZ * clustersX * clustersY;
  let clusterRecord = clusterRecords.records[u32(clusterIndex)];
  let clusterOffset = i32(clusterRecord.x);
  let clusterLightCount = min(i32(clusterRecord.y), maxLightsPerCluster);
  let pointLightCount = i32(clamp(pointLights.data[0].x, 0.0, f32(${MAX_DYNAMIC_POINT_LIGHTS})));
  for (var ci = 0; ci < ${MAX_DYNAMIC_POINT_LIGHTS}; ci = ci + 1) {
    if (ci >= clusterLightCount) {
      break;
    }
    let lightIndex = i32(clusterLightIndices.indices[u32(clusterOffset + ci)]);
    if (lightIndex < 0 || lightIndex >= pointLightCount) {
      continue;
    }
    let posRange = pointLights.data[lightIndex * 4 + 1];
    let colorIntensity = pointLights.data[lightIndex * 4 + 2];
    let lightParams0 = pointLights.data[lightIndex * 4 + 3];
    let lightParams1 = pointLights.data[lightIndex * 4 + 4];
    let toLight = posRange.xyz - in.worldPos;
    let distanceToLight = length(toLight);
    let packedRange = posRange.w;
    let pointLightCastsShadows = packedRange > 0.0;
    let range = max(0.001, abs(packedRange));
    if (distanceToLight >= range) {
      continue;
    }
    let L = toLight / max(0.0001, distanceToLight);
    let normalizedDistance = distanceToLight / range;
    let falloff = clamp(1.0 - normalizedDistance, 0.0, 1.0);
    let attenuationCore = (falloff * falloff) / (0.35 + normalizedDistance * normalizedDistance * 2.2);
    let attenuationEdgeSoftness = clamp(lightParams0.x, 0.1, 0.95);
    let edgeSoftness = 1.0 - smoothstep(attenuationEdgeSoftness, 1.0, normalizedDistance);
    let lightTypeEncoded = i32(round(lightParams0.y));
    let shadowTechnique = select(0, 1, lightTypeEncoded >= 10);
    let lightType = lightTypeEncoded - shadowTechnique * 10;
    var typeAttenuation = 1.0;
    if (lightType == 1) {
      let innerConeCos = clamp(lightParams0.z, -1.0, 1.0);
      let outerConeCos = clamp(lightParams0.w, -1.0, innerConeCos);
      let lightDirection = normalize(lightParams1.xyz);
      let cosTheta = dot(normalize(-L), lightDirection);
      typeAttenuation *= smoothstep(outerConeCos, innerConeCos, cosTheta);
    } else if (lightType == 2) {
      let areaNormal = normalize(lightParams1.xyz);
      let areaFacing = clamp(dot(normalize(-L), areaNormal), 0.0, 1.0);
      let areaSize = max(0.001, lightParams0.z);
      let areaSpread = clamp(areaSize / (areaSize + distanceToLight), 0.0, 1.0);
      typeAttenuation *= mix(0.35, 1.0, areaFacing) * mix(0.6, 1.0, areaSpread);
    }
    let attenuation = attenuationCore * edgeSoftness * typeAttenuation;
    var lightRadiance = colorIntensity.xyz * max(0.0, colorIntensity.w) * attenuation * 2.2;
    if (frame.shadowsEnabled > 0.5 && effectiveReceivesShadows > 0.5 && pointLightCastsShadows) {
      var pointShadowOcclusion = 0.0;
      let shadowSoftness = clamp(lightParams0.x, 0.1, 0.95);
      let spotDirection = normalize(lightParams1.xyz);
      let spotOuterConeCos = clamp(lightParams0.w, -1.0, 1.0);
      let areaSize = max(0.001, lightParams0.z);
      for (var si = 0; si < ${MAX_SHADOW_CASTERS}; si = si + 1) {
        let caster = shadowCasters.casters[si];
        let radius = caster.w;
        if (radius <= 0.0001) {
          continue;
        }
        if (shadowTechnique == 1 && lightType == 1) {
          let casterFromLight = normalize(caster.xyz - posRange.xyz);
          if (dot(casterFromLight, spotDirection) < spotOuterConeCos) {
            continue;
          }
        }
        let toCaster = caster.xyz - in.worldPos;
        let projection = dot(toCaster, L);
        if (projection <= 0.0 || projection >= distanceToLight) {
          continue;
        }
        let closest = toCaster - L * projection;
        let distanceSq = dot(closest, closest);
        let radiusSq = radius * radius;
        if (distanceSq < radiusSq) {
          var blocker = 1.0 - smoothstep(0.0, radiusSq, distanceSq);
          if (shadowTechnique == 1) {
            let softnessScale = mix(0.65, 1.5, shadowSoftness);
            blocker = 1.0 - smoothstep(0.0, radiusSq * softnessScale, distanceSq);
            if (lightType == 2) {
              let penumbra = clamp((distanceToLight - projection) / max(0.001, projection), 0.0, 1.0);
              let penumbraSoftening = clamp(areaSize * penumbra / (areaSize + 1.0), 0.0, 1.0);
              blocker *= mix(1.0, 0.35, penumbraSoftening);
            }
          }
          pointShadowOcclusion = max(pointShadowOcclusion, blocker);
        }
      }
      let pointShadowStrength = clamp(lightParams1.w, 0.0, 2.5);
      let pointShadowVisibility = 1.0 - clamp(pointShadowOcclusion * pointShadowStrength, 0.0, 1.0);
      lightRadiance *= max(0.02, pointShadowVisibility);
    }
    rad += evalPBR(alb, met, rou, N, V, L, lightRadiance, anisotropyDirection, anisotropyStrength);
    rad += evalClearCoat(effectiveClearCoatFactor, effectiveClearCoatRoughness, coatN, V, L, lightRadiance);
  }

  rad += alb * vec3f(0.05, 0.07, 0.11) * (1 - met) * ao * ambientStrength;

  let R = reflect(-V, N);
  let f0 = mix(vec3f(0.04), alb, met);
  let envF = fSchlick(max(dot(N, V), 0.0), f0);
  let envSpec = sampleEnvironment(R, frame.cameraPosition, kd, directionalLightingScale);
  let envStrength = mix(0.25, 1.0, met) * (1.0 - rou * 0.85) * mix(0.5, 1.0, ao) * envSpecStrength;
  rad += envSpec * envF * envStrength;
  let coatR = reflect(-V, coatN);
  let coatRoughness = clamp(effectiveClearCoatRoughness * effectiveClearCoatRoughness, 0.015, 1.0);
  let coatF = fSchlick(max(dot(coatN, V), 0.0), vec3f(0.06));
  let coatFactor = clamp(effectiveClearCoatFactor, 0.0, 2.0);
  let coatLayerF = mix(vec3f(0.18), coatF, 0.5) * coatFactor;
  rad *= clamp(vec3f(1.0) - coatF * min(coatFactor, 1.0) * 0.28, vec3f(0.4), vec3f(1.0));
  let coatEnvSpec = sampleEnvironment(coatR, frame.cameraPosition, kd, directionalLightingScale);
  let coatEnvStrength = (1.1 + coatFactor * 1.5) * (1.0 - coatRoughness * 0.8);
  rad += coatEnvSpec * coatLayerF * coatEnvStrength;

  let emissiveContribution =
    effectiveEmissive *
    emissiveSample *
    instanceEmissiveTint.rgb *
    effectiveEmissiveIntensity;
  rad += emissiveContribution;

  if (frame.shadowsEnabled > 0.5 && effectiveReceivesShadows > 0.5 && directionalLightingScale > 0.001) {
    let shadowMode = shadowMap.maxYFarModeStrength.z;
    if (shadowMode > 0.5) {
      let shadowVisibility = computeShadowMapVisibility(in.worldPos);
      let shadowStrength = clamp(shadowMap.maxYFarModeStrength.w, 0.0, 1.0);
      rad *= max(shadowMinVisibility, mix(1.0, shadowVisibility, shadowStrength));
    } else {
    var shadowOcclusion = 0.0;
    for (var i = 0; i < ${MAX_SHADOW_CASTERS}; i = i + 1) {
      let caster = shadowCasters.casters[i];
      let radius = caster.w;
      if (radius <= 0.0001) {
        continue;
      }
      if (frame.shadowReceiverHeight > -900.0 && caster.y <= frame.shadowReceiverHeight + 0.02) {
        continue;
      }
      let toCaster = caster.xyz - in.worldPos;
      let t = dot(toCaster, kd);
      if (t <= 0.0) {
        continue;
      }
      let closest = toCaster - kd * t;
      let distanceSq = dot(closest, closest);
      let radiusSq = radius * radius;
      if (distanceSq < radiusSq) {
        let thickness = clamp((radiusSq - distanceSq) / max(radiusSq, 0.0001), 0.0, 1.0);
        let softness = smoothstep(0.0, radius * 2.5, t);
        shadowOcclusion = max(shadowOcclusion, thickness * softness);
      }
    }

    var receiverMask = 1.0;
    if (frame.shadowReceiverHeight > -900.0) {
      let receiverDistance = abs(in.worldPos.y - frame.shadowReceiverHeight);
      let band = max(0.01, frame.shadowReceiverBand);
      let onReceiver = 1.0 - smoothstep(band, band * 2.5, receiverDistance);
      let upFacing = smoothstep(0.25, 0.75, N.y);
      receiverMask = onReceiver * upFacing;
    }
    shadowOcclusion *= receiverMask;

    let ndl = clamp(dot(N, kd), 0.0, 1.0);
    let baseVisibility = mix(0.58, 1.0, smoothstep(0.05, 0.65, ndl));
    let occlusionVisibility = 1.0 - shadowOcclusion * 0.75;
    rad *= max(0.2, baseVisibility * occlusionVisibility);
    }
  }

  let dist = length(frame.cameraPosition - in.worldPos);
  if (frame.fogEnabled > 0.5) {
    let dr = max(0.001, frame.fogEndDistance - frame.fogStartDistance);
    let df = clamp((dist - frame.fogStartDistance)/dr, 0, 1);
    let dd = 1.0 - exp(-dist * max(0.0, frame.fogDensity));
    let hf = select(1.0, exp(-max(0.0, in.worldPos.y) * frame.fogHeightFalloff), frame.fogHeightFalloff > 0);
    rad = mix(rad, frame.fogColor, clamp(df * dd * hf, 0, 1));
  }

  let ld = clamp(dist / frame.cameraFar, 0, 1);
  let transmission = select(0.0, clamp(1.0 - alpha, 0.0, 1.0), effectiveTransparent > 0.5) * effectiveRefractionStrength;
  let iorQ = u32(round(clamp((effectiveIor - 1.0) / 1.5, 0.0, 1.0) * 127.0));
  let stepsQ = u32(round(clamp((effectiveRefractionSteps - 1.0) / (${REFRACTION_MARCH_STEPS_MAX_F} - 1.0), 0.0, 1.0) * 31.0));
  let biasQ = u32(round(clamp((effectiveRefractionDepthBias - 0.0005) / 0.0395, 0.0, 1.0) * 255.0));
  let packedRefraction = f32(iorQ + (stepsQ << 7u) + (biasQ << 12u)) / 1048575.0;

  var o: SceneOut;
  // Replace NaN/Inf with 0 so bloom can't smear garbage into wide black blocks.
  let safeRad = select(vec3f(0.0), rad, all(rad < vec3f(1e10)) & all(rad > vec3f(-1e10)));
  let safeEmissive = select(vec3f(0.0), emissiveContribution, all(emissiveContribution < vec3f(1e10)) & all(emissiveContribution > vec3f(-1e10)));
  o.hdr = vec4f(safeRad, alpha);
  o.normal = vec4f(N * 0.5 + vec3f(0.5), transmission);
  o.matBuf = vec4f(packedRefraction, ld, rou, met);
  o.emissiveBuf = vec4f(safeEmissive, alpha);
  return o;
}
`;

const SHADOW_MAP_SHADER = /* wgsl */ `
struct ShadowMapUniforms {
  rightMinX: vec4f,
  upMinY: vec4f,
  forwardNear: vec4f,
  originMaxX: vec4f,
  maxYFarModeStrength: vec4f,
  params: vec4f,
}
struct TransformUniforms { model: mat4x4f, }
@group(0) @binding(0) var<uniform> shadowMap: ShadowMapUniforms;
@group(1) @binding(0) var<uniform> transform: TransformUniforms;

@vertex fn vsMain(@location(0) pos: vec3f) -> @builtin(position) vec4f {
  let worldPos = (transform.model * vec4f(pos, 1.0)).xyz;
  let rel = worldPos - shadowMap.originMaxX.xyz;
  let lx = dot(rel, shadowMap.rightMinX.xyz);
  let ly = dot(rel, shadowMap.upMinY.xyz);
  let lz = dot(rel, shadowMap.forwardNear.xyz);
  let minX = shadowMap.rightMinX.w;
  let minY = shadowMap.upMinY.w;
  let nearZ = shadowMap.forwardNear.w;
  let maxX = shadowMap.originMaxX.w;
  let maxY = shadowMap.maxYFarModeStrength.x;
  let farZ = shadowMap.maxYFarModeStrength.y;
  let extentX = max(0.0001, maxX - minX);
  let extentY = max(0.0001, maxY - minY);
  let extentZ = max(0.0001, farZ - nearZ);
  let u = (lx - minX) / extentX;
  let v = (ly - minY) / extentY;
  let z = clamp((lz - nearZ) / extentZ, 0.0, 1.0);
  let ndcX = u * 2.0 - 1.0;
  let ndcY = 1.0 - v * 2.0;
  return vec4f(ndcX, ndcY, z, 1.0);
}
`;

const SHADOW_MAP_INSTANCED_SHADER = /* wgsl */ `
struct ShadowMapUniforms {
  rightMinX: vec4f,
  upMinY: vec4f,
  forwardNear: vec4f,
  originMaxX: vec4f,
  maxYFarModeStrength: vec4f,
  params: vec4f,
}
@group(0) @binding(0) var<uniform> shadowMap: ShadowMapUniforms;
struct RigPaletteBuffer {
  data: array<vec4f>,
}
@group(1) @binding(0) var<storage, read> rigPalette: RigPaletteBuffer;

fn loadRigPaletteMatrix(matrixIndex: u32) -> mat4x4f {
  let base = matrixIndex * 4u;
  return mat4x4f(
    rigPalette.data[base + 0u],
    rigPalette.data[base + 1u],
    rigPalette.data[base + 2u],
    rigPalette.data[base + 3u],
  );
}

@vertex fn vsMain(
  @location(0) pos: vec3f,
  @location(4) iCol0: vec4f,
  @location(5) iCol1: vec4f,
  @location(6) iCol2: vec4f,
  @location(7) iCol3: vec4f,
) -> @builtin(position) vec4f {
  let model = mat4x4f(iCol0, iCol1, iCol2, iCol3);
  let worldPos = (model * vec4f(pos, 1.0)).xyz;
  let rel = worldPos - shadowMap.originMaxX.xyz;
  let lx = dot(rel, shadowMap.rightMinX.xyz);
  let ly = dot(rel, shadowMap.upMinY.xyz);
  let lz = dot(rel, shadowMap.forwardNear.xyz);
  let minX = shadowMap.rightMinX.w;
  let minY = shadowMap.upMinY.w;
  let nearZ = shadowMap.forwardNear.w;
  let maxX = shadowMap.originMaxX.w;
  let maxY = shadowMap.maxYFarModeStrength.x;
  let farZ = shadowMap.maxYFarModeStrength.y;
  let extentX = max(0.0001, maxX - minX);
  let extentY = max(0.0001, maxY - minY);
  let extentZ = max(0.0001, farZ - nearZ);
  let u = (lx - minX) / extentX;
  let v = (ly - minY) / extentY;
  let z = clamp((lz - nearZ) / extentZ, 0.0, 1.0);
  let ndcX = u * 2.0 - 1.0;
  let ndcY = 1.0 - v * 2.0;
  return vec4f(ndcX, ndcY, z, 1.0);
}

@vertex fn vsMainRigged(
  @location(0) pos: vec3f,
  @location(13) jointIndices: vec4u,
  @location(14) jointWeights: vec4f,
  @location(4) iCol0: vec4f,
  @location(5) iCol1: vec4f,
  @location(6) iCol2: vec4f,
  @location(7) iCol3: vec4f,
  @location(11) instanceRig0: vec4f,
  @location(12) instanceRig1: vec4f,
) -> @builtin(position) vec4f {
  let model = mat4x4f(iCol0, iCol1, iCol2, iCol3);
  let paletteOffset = u32(max(0.0, instanceRig0.w));
  let jointCount = u32(max(0.0, instanceRig1.x));
  var localPosition = pos;

  if (jointCount > 0u) {
    let weights = max(jointWeights, vec4f(0.0));
    let weightSum = max(dot(weights, vec4f(1.0)), 0.0001);
    let normalizedWeights = weights / weightSum;

    let jointIndex0 = min(jointIndices.x, max(0u, jointCount - 1u));
    let jointIndex1 = min(jointIndices.y, max(0u, jointCount - 1u));
    let jointIndex2 = min(jointIndices.z, max(0u, jointCount - 1u));
    let jointIndex3 = min(jointIndices.w, max(0u, jointCount - 1u));

    let matrix0 = loadRigPaletteMatrix(paletteOffset + jointIndex0);
    let matrix1 = loadRigPaletteMatrix(paletteOffset + jointIndex1);
    let matrix2 = loadRigPaletteMatrix(paletteOffset + jointIndex2);
    let matrix3 = loadRigPaletteMatrix(paletteOffset + jointIndex3);

    localPosition =
      (matrix0 * vec4f(pos, 1.0)).xyz * normalizedWeights.x +
      (matrix1 * vec4f(pos, 1.0)).xyz * normalizedWeights.y +
      (matrix2 * vec4f(pos, 1.0)).xyz * normalizedWeights.z +
      (matrix3 * vec4f(pos, 1.0)).xyz * normalizedWeights.w;
  }

  let worldPos = (model * vec4f(localPosition, 1.0)).xyz;
  let rel = worldPos - shadowMap.originMaxX.xyz;
  let lx = dot(rel, shadowMap.rightMinX.xyz);
  let ly = dot(rel, shadowMap.upMinY.xyz);
  let lz = dot(rel, shadowMap.forwardNear.xyz);
  let minX = shadowMap.rightMinX.w;
  let minY = shadowMap.upMinY.w;
  let nearZ = shadowMap.forwardNear.w;
  let maxX = shadowMap.originMaxX.w;
  let maxY = shadowMap.maxYFarModeStrength.x;
  let farZ = shadowMap.maxYFarModeStrength.y;
  let extentX = max(0.0001, maxX - minX);
  let extentY = max(0.0001, maxY - minY);
  let extentZ = max(0.0001, farZ - nearZ);
  let u = (lx - minX) / extentX;
  let v = (ly - minY) / extentY;
  let z = clamp((lz - nearZ) / extentZ, 0.0, 1.0);
  let ndcX = u * 2.0 - 1.0;
  let ndcY = 1.0 - v * 2.0;
  return vec4f(ndcX, ndcY, z, 1.0);
}
`;

const AO_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var matTex: texture_2d<f32>;
@group(0) @binding(3) var normTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}

fn hash12(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + dot(p3, p3.yzx + vec3f(33.33));
  return fract((p3.x + p3.y) * p3.z);
}

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  if (frame.aoEnabled < 0.5) {
    return vec4f(1, 1, 1, 1);
  }
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let invRes = vec2f(1.0 / max(1.0, frame.width), 1.0 / max(1.0, frame.height));
  // Material G channel stores linearDepth / 60. Recover meters.
  let centerMat = textureSampleLevel(matTex, samp, sampleUv, 0.0);
  let centerDepth = centerMat.y * 60.0;
  // Skip the sky (mat.y == 1.0 -> 60m) entirely so we don't author occlusion
  // for the background. This also avoids producing dark silhouettes at the
  // edge of geometry against the sky.
  if (centerMat.y >= 0.999) {
    return vec4f(1, 1, 1, 1);
  }
  let normal = normalize(textureSampleLevel(normTex, samp, sampleUv, 0.0).xyz * 2.0 - vec3f(1.0));

  let radius = max(0.001, frame.aoRadius);
  let intensity = max(0.0, frame.aoIntensity);
  // Project the world-space radius into screen space using a perspective
  // approximation so the kernel scales with distance.
  let projScale = max(1.0, frame.height) / (2.0 * tan(frame.cameraFovY * 0.5));
  let screenRadius = clamp(radius * projScale / max(0.1, centerDepth), 1.0, 96.0);

  var occlusion = 0.0;
  var weight = 0.0;
  let taps: i32 = 8;
  let jitter = hash12(in.position.xy);
  for (var i: i32 = 0; i < taps; i = i + 1) {
    let fi = f32(i);
    let angle = fi * 2.39996323 + jitter * 6.2831853;
    let ring = sqrt((fi + 0.5) / f32(taps));
    let dir = vec2f(cos(angle), sin(angle));
    let offset = dir * ring * screenRadius * invRes;
    let uv = clamp(sampleUv + offset, vec2f(0.0), vec2f(1.0));
    let sampleMat = textureSampleLevel(matTex, samp, uv, 0.0);
    if (sampleMat.y >= 0.999) {
      continue;
    }
    let sampleDepth = sampleMat.y * 60.0;
    let delta = centerDepth - sampleDepth;
    // Range falloff: ignore samples that are much closer or further than the
    // search radius. This is the silhouette/edge rejection that prevents the
    // dark outline.
    let rangeWeight = smoothstep(0.0, 1.0, radius / max(0.0001, abs(delta)));
    let horizon = max(0.0, delta - 0.001);
    let sampleNormal = normalize(textureSampleLevel(normTex, samp, uv, 0.0).xyz * 2.0 - vec3f(1.0));
    let normalWeight = clamp(1.0 - dot(normal, sampleNormal), 0.0, 1.0);
    occlusion = occlusion + horizon * rangeWeight * normalWeight;
    weight = weight + rangeWeight;
  }

  let occlusionFactor = clamp((occlusion / max(0.0001, weight)) * intensity * 0.75, 0.0, 0.85);
  let ao = 1.0 - occlusionFactor;
  return vec4f(vec3f(ao), 1.0);
}
`;

const BLOOM_PREFILTER_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var hdrTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}

fn bloomMask(luma: f32, threshold: f32, knee: f32) -> f32 {
  let edge0 = max(0.0, threshold - knee);
  let edge1 = threshold + knee;
  let t = clamp((luma - edge0) / max(0.0001, edge1 - edge0), 0.0, 1.0);
  // Smooth cubic curve keeps transitions soft and avoids binary sparkle.
  return t * t * (3.0 - 2.0 * t);
}

// Helper to clamp and sanitize color, treating NaN as 0
fn safeColor(v: vec3f) -> vec3f {
  return clamp(v, vec3f(0.0), vec3f(65504.0));
}

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  if (frame.bloomEnabled < 0.5) {
    return vec4f(0, 0, 0, 1);
  }
  let strength = max(0.0, frame.bloomIntensity);
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let tx = vec2f(1/frame.width, 1/frame.height);
  let radiusScale = 2.0 + strength * 1.5;
  let threshold = frame.bloomThreshold;
  let knee = max(0.0001, frame.bloomKnee);

  var col = vec3f(0);
  var ws = 0.0;

  // Prefilter only. Blur is handled by dedicated separable passes.
  let center = safeColor(textureSample(hdrTex, samp, sampleUv).xyz);
  let centerLuma = dot(center, vec3f(0.2126, 0.7152, 0.0722));
  let centerMask = bloomMask(centerLuma, threshold, knee);
  let centerBoost = centerMask * (0.7 + strength * 1.05);
  let centerCompressed = center / (vec3f(1.0) + center * 0.2);
  col += centerCompressed * centerBoost;
  ws += centerBoost;

  let offs = array<vec2f, 8>(
    vec2f( 1.0,  0.0), vec2f(-1.0,  0.0), vec2f( 0.0,  1.0), vec2f( 0.0, -1.0),
    vec2f( 0.71,  0.71), vec2f(-0.71,  0.71), vec2f( 0.71, -0.71), vec2f(-0.71, -0.71)
  );
  for (var i = 0; i < 8; i = i + 1) {
    let uv = sampleUv + offs[i] * tx * radiusScale;
    let sc = safeColor(textureSample(hdrTex, samp, uv).xyz);
    let luma = dot(sc, vec3f(0.2126, 0.7152, 0.0722));
    let mask = bloomMask(luma, threshold, knee);
    let boosted = mask * (0.5 + strength * 0.85);
    let compressed = sc / (vec3f(1.0) + sc * 0.2);
    col += compressed * boosted * 0.11;
    ws += boosted * 0.11;
  }

  if (ws > 0) {
    col = (col / ws) * (0.45 + strength * 1.0);
  }
  return vec4f(col, 1);
}
`;

const BLOOM_BLUR_HORIZONTAL_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.bloomEnabled < 0.5) {
    return vec4f(0, 0, 0, 1);
  }
  let strength = max(0.0, frame.bloomIntensity);
  // Texel size derived from the actual source texture (quarter-res bloom
  // chain), not the viewport; this keeps the kernel covering the same
  // fraction of screen regardless of resolution.
  let dims = vec2f(textureDimensions(srcTex));
  let texel = vec2f(1.0 / max(1.0, dims.x), 0.0);
  // Small per-pass radius. Width is built up by iterating the H/V pair
  // multiple times; large per-tap offsets here would produce visible
  // discrete sample positions / bokeh-like ghosts.
  let radius = 1.0;
  // 7-tap linear-sample Gaussian (sigma ~= 2.0).
  let w0 = 0.1964825;
  let w1 = 0.2969069;
  let w2 = 0.0944703;
  let w3 = 0.0103813;
  var col = textureSample(srcTex, samp, sampleUv).xyz * w0;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 1.411765).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 1.411765).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 3.294118).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 3.294118).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 5.176471).xyz * w3;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 5.176471).xyz * w3;
  return vec4f(col, 1);
}
`;

const BLOOM_BLUR_VERTICAL_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.bloomEnabled < 0.5) {
    return vec4f(0, 0, 0, 1);
  }
  let strength = max(0.0, frame.bloomIntensity);
  let dims = vec2f(textureDimensions(srcTex));
  let texel = vec2f(0.0, 1.0 / max(1.0, dims.y));
  let radius = 1.0;
  let w0 = 0.1964825;
  let w1 = 0.2969069;
  let w2 = 0.0944703;
  let w3 = 0.0103813;
  var col = textureSample(srcTex, samp, sampleUv).xyz * w0;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 1.411765).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 1.411765).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 3.294118).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 3.294118).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 5.176471).xyz * w3;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 5.176471).xyz * w3;
  return vec4f(col, 1);
}
`;

const DOF_PREFILTER_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var hdrTex: texture_2d<f32>;
@group(0) @binding(3) var matTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let source = textureSample(hdrTex, samp, sampleUv).xyz;
  if (frame.dofEnabled < 0.5) {
    return vec4f(source, 0);
  }
  let mat = textureSample(matTex, samp, sampleUv);
  let ld = mat.y * 60;
  let cn = clamp(abs(ld - frame.dofFocusDistance) / max(0.001, frame.dofFocusRange), 0, 1);
  let coc = clamp(cn * frame.dofAperture, 0, frame.dofMaxCoc);
  let blurMask = clamp(coc / max(0.001, frame.dofMaxCoc), 0, 1);
  return vec4f(source, blurMask);
}
`;

const DOF_BLUR_HORIZONTAL_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.dofEnabled < 0.5) {
    return textureSample(srcTex, samp, sampleUv);
  }
  let radius = 0.9 + frame.dofAperture * 0.35;
  let texel = vec2f(1.0 / max(1.0, frame.width), 0.0);
  let w0 = 0.227027;
  let w1 = 0.1945946;
  let w2 = 0.1216216;
  let w3 = 0.054054;
  let w4 = 0.016216;
  var col = textureSample(srcTex, samp, sampleUv) * w0;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 1.0) * w1;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 1.0) * w1;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 2.0) * w2;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 2.0) * w2;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 3.0) * w3;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 3.0) * w3;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 4.0) * w4;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 4.0) * w4;
  return col;
}
`;

const DOF_BLUR_VERTICAL_COMBINE_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var blurTex: texture_2d<f32>;
@group(0) @binding(3) var hdrTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let original = textureSample(hdrTex, samp, sampleUv).xyz;
  if (frame.dofEnabled < 0.5) {
    return vec4f(original, 1);
  }
  let radius = 0.9 + frame.dofAperture * 0.35;
  let texel = vec2f(0.0, 1.0 / max(1.0, frame.height));
  let w0 = 0.227027;
  let w1 = 0.1945946;
  let w2 = 0.1216216;
  let w3 = 0.054054;
  let w4 = 0.016216;
  var blurred = textureSample(blurTex, samp, sampleUv) * w0;
  blurred += textureSample(blurTex, samp, sampleUv + texel * radius * 1.0) * w1;
  blurred += textureSample(blurTex, samp, sampleUv - texel * radius * 1.0) * w1;
  blurred += textureSample(blurTex, samp, sampleUv + texel * radius * 2.0) * w2;
  blurred += textureSample(blurTex, samp, sampleUv - texel * radius * 2.0) * w2;
  blurred += textureSample(blurTex, samp, sampleUv + texel * radius * 3.0) * w3;
  blurred += textureSample(blurTex, samp, sampleUv - texel * radius * 3.0) * w3;
  blurred += textureSample(blurTex, samp, sampleUv + texel * radius * 4.0) * w4;
  blurred += textureSample(blurTex, samp, sampleUv - texel * radius * 4.0) * w4;
  let blurMask = clamp(blurred.a, 0.0, 1.0);
  let color = mix(original, blurred.rgb, blurMask);
  return vec4f(color, 1);
}
`;

const MOTION_BLUR_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var hdrTex: texture_2d<f32>;
@group(0) @binding(3) var matTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let center = textureSample(hdrTex, samp, sampleUv).xyz;
  let enabledMask = select(0.0, 1.0, frame.motionBlurEnabled > 0.5);
  let depthProxy = textureSample(matTex, samp, sampleUv).y;
  let baseMotion = vec2f(frame.motionDeltaRight, -frame.motionDeltaUp);
  let radial = sampleUv - vec2f(0.5, 0.5);
  let radialLength = max(0.0001, length(radial));
  let radialDir = radial / radialLength;
  let radialMotion = radialDir * frame.motionDeltaForward * 0.55;
  let combinedMotion = baseMotion + radialMotion;
  let combinedLength = length(combinedMotion);
  let motionMask = select(0.0, 1.0, combinedLength > 0.00001) * enabledMask;
  let safeLength = max(0.00001, combinedLength);

  let samples = clamp(frame.motionBlurSamples, 1.0, 12.0);
  let pixel = vec2f(1.0 / max(1.0, frame.width), 1.0 / max(1.0, frame.height));
  let motionScale = frame.motionBlurStrength * frame.motionBlurShutterScale;
  let depthScale = clamp(0.3 + depthProxy * 0.7, 0.2, 1.0);
  let dir = (combinedMotion / safeLength) * combinedLength * motionScale * depthScale * 120.0 * pixel * motionMask;

  var accum = center;
  var weightSum = 1.0;
  for (var step = 1; step <= 12; step = step + 1) {
    let stepF = f32(step);
    let sampleMask = select(0.0, 1.0, stepF <= samples);
    let t = stepF / max(1.0, samples);
    let weight = (1.0 - t * 0.7) * sampleMask;
    accum += textureSample(hdrTex, samp, sampleUv + dir * t).xyz * weight;
    accum += textureSample(hdrTex, samp, sampleUv - dir * t).xyz * weight;
    weightSum += weight * 2.0;
  }

  return vec4f(accum / max(0.0001, weightSum), 1);
}
`;

const FXAA_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
fn luma(color: vec3f) -> f32 {
  return dot(color, vec3f(0.299, 0.587, 0.114));
}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let uv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let invResolution = vec2f(1.0 / max(1.0, frame.width), 1.0 / max(1.0, frame.height));

  let rgbM = textureSampleLevel(srcTex, samp, uv, 0.0).rgb;
  let rgbNW = textureSampleLevel(srcTex, samp, uv + vec2f(-1.0, -1.0) * invResolution, 0.0).rgb;
  let rgbNE = textureSampleLevel(srcTex, samp, uv + vec2f(1.0, -1.0) * invResolution, 0.0).rgb;
  let rgbSW = textureSampleLevel(srcTex, samp, uv + vec2f(-1.0, 1.0) * invResolution, 0.0).rgb;
  let rgbSE = textureSampleLevel(srcTex, samp, uv + vec2f(1.0, 1.0) * invResolution, 0.0).rgb;

  let lumaM = luma(rgbM);
  let lumaNW = luma(rgbNW);
  let lumaNE = luma(rgbNE);
  let lumaSW = luma(rgbSW);
  let lumaSE = luma(rgbSE);

  let lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  let range = lumaMax - lumaMin;
  if (range < max(0.0312, lumaMax * 0.125)) {
    return vec4f(rgbM, 1.0);
  }

  var dir = vec2f(0.0, 0.0);
  dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
  dir.y = (lumaNW + lumaSW) - (lumaNE + lumaSE);

  let dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.0625 * 0.25, 0.001);
  let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2f(-8.0), vec2f(8.0)) * invResolution;

  let rgbA = 0.5 * (
    textureSampleLevel(srcTex, samp, uv + dir * (1.0 / 3.0 - 0.5), 0.0).rgb +
    textureSampleLevel(srcTex, samp, uv + dir * (2.0 / 3.0 - 0.5), 0.0).rgb
  );
  let rgbB = rgbA * 0.5 + 0.25 * (
    textureSampleLevel(srcTex, samp, uv + dir * -0.5, 0.0).rgb +
    textureSampleLevel(srcTex, samp, uv + dir * 0.5, 0.0).rgb
  );

  let lumaB = luma(rgbB);
  if (lumaB < lumaMin || lumaB > lumaMax) {
    return vec4f(rgbA, 1.0);
  }
  return vec4f(rgbB, 1.0);
}
`;

const SMAA_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
fn luminance(color: vec3f) -> f32 {
  return dot(color, vec3f(0.2126, 0.7152, 0.0722));
}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let uv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let center = textureSampleLevel(srcTex, samp, uv, 0.0).rgb;
  let lumaCenter = luminance(center);

  let px = vec2f(1.0 / max(1.0, frame.width), 1.0 / max(1.0, frame.height));
  let lumaL = luminance(textureSampleLevel(srcTex, samp, uv + vec2f(-px.x, 0.0), 0.0).rgb);
  let lumaR = luminance(textureSampleLevel(srcTex, samp, uv + vec2f(px.x, 0.0), 0.0).rgb);
  let lumaU = luminance(textureSampleLevel(srcTex, samp, uv + vec2f(0.0, px.y), 0.0).rgb);
  let lumaD = luminance(textureSampleLevel(srcTex, samp, uv + vec2f(0.0, -px.y), 0.0).rgb);

  let edgeH = abs(lumaL - lumaCenter) + abs(lumaR - lumaCenter);
  let edgeV = abs(lumaU - lumaCenter) + abs(lumaD - lumaCenter);
  let edge = max(edgeH, edgeV);
  let threshold = max(0.03, lumaCenter * 0.08);
  if (edge < threshold) {
    return vec4f(center, 1.0);
  }

  let horizontalEdge = edgeH >= edgeV;
  let a = select(
    textureSampleLevel(srcTex, samp, uv + vec2f(0.0, -px.y), 0.0).rgb,
    textureSampleLevel(srcTex, samp, uv + vec2f(-px.x, 0.0), 0.0).rgb,
    horizontalEdge
  );
  let b = select(
    textureSampleLevel(srcTex, samp, uv + vec2f(0.0, px.y), 0.0).rgb,
    textureSampleLevel(srcTex, samp, uv + vec2f(px.x, 0.0), 0.0).rgb,
    horizontalEdge
  );
  let c = select(
    textureSampleLevel(srcTex, samp, uv + vec2f(0.0, -2.0 * px.y), 0.0).rgb,
    textureSampleLevel(srcTex, samp, uv + vec2f(-2.0 * px.x, 0.0), 0.0).rgb,
    horizontalEdge
  );
  let d = select(
    textureSampleLevel(srcTex, samp, uv + vec2f(0.0, 2.0 * px.y), 0.0).rgb,
    textureSampleLevel(srcTex, samp, uv + vec2f(2.0 * px.x, 0.0), 0.0).rgb,
    horizontalEdge
  );

  let blended1 = (a + b) * 0.5;
  let blended2 = (c + d) * 0.5;
  let blendWeight = clamp((edge - threshold) * 7.0, 0.0, 1.0);
  let aa = mix(center, mix(blended1, blended2, 0.35), blendWeight * 0.85);
  return vec4f(aa, 1.0);
}
`;

const PRESENT_TEXTURE_SHADER = /* wgsl */ `
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let uv = vec2f(in.uv.x, 1.0 - in.uv.y);
  return textureSample(srcTex, samp, uv);
}
`;

// Anime4K-inspired single-pass upscaler: a 9-tap Catmull-Rom bicubic
// reconstruction (Krzysztof Narkowicz's optimized form) followed by a
// CAS-style local-contrast adaptive sharpen. The bicubic restores edges
// the bilinear hardware sampler would have smeared; the sharpen tightens
// them again without ringing on smooth gradients (the adaptation factor
// vanishes where local variance is low). The pass is a no-op semantically
// when the source matches the destination resolution, so callers must
// skip it entirely at `renderScale === 1` to avoid the extra fillrate.
const UPSCALE_SHADER = /* wgsl */ `
struct UpscaleUniforms {
  srcWidth: f32,
  srcHeight: f32,
  pad0: f32,
  pad1: f32,
};
@group(0) @binding(0) var<uniform> upscaleFrame: UpscaleUniforms;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
fn sampleCatmullRom(uv: vec2f, texSize: vec2f, invTexSize: vec2f) -> vec3f {
  let samplePos = uv * texSize;
  let texPos1 = floor(samplePos - vec2f(0.5)) + vec2f(0.5);
  let f = samplePos - texPos1;
  let f2 = f * f;
  let f3 = f * f2;
  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + vec2f(1.0);
  let w3 = 0.5 * (f3 - f2);
  let w2 = vec2f(1.0) - w0 - w1 - w3;
  let w12 = w1 + w2;
  let offset12 = w2 / max(w12, vec2f(0.0001));
  let texPos0 = texPos1 - vec2f(1.0);
  let texPos3 = texPos1 + vec2f(2.0);
  let texPos12 = texPos1 + offset12;
  let uv0 = texPos0 * invTexSize;
  let uv3 = texPos3 * invTexSize;
  let uv12 = texPos12 * invTexSize;
  var result = vec3f(0.0);
  result += textureSampleLevel(srcTex, samp, vec2f(uv0.x,  uv0.y),  0.0).rgb * (w0.x  * w0.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv12.x, uv0.y),  0.0).rgb * (w12.x * w0.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv3.x,  uv0.y),  0.0).rgb * (w3.x  * w0.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv0.x,  uv12.y), 0.0).rgb * (w0.x  * w12.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv12.x, uv12.y), 0.0).rgb * (w12.x * w12.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv3.x,  uv12.y), 0.0).rgb * (w3.x  * w12.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv0.x,  uv3.y),  0.0).rgb * (w0.x  * w3.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv12.x, uv3.y),  0.0).rgb * (w12.x * w3.y);
  result += textureSampleLevel(srcTex, samp, vec2f(uv3.x,  uv3.y),  0.0).rgb * (w3.x  * w3.y);
  return max(result, vec3f(0.0));
}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let uv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let texSize = vec2f(max(1.0, upscaleFrame.srcWidth), max(1.0, upscaleFrame.srcHeight));
  let invTexSize = vec2f(1.0) / texSize;
  let upsampled = sampleCatmullRom(uv, texSize, invTexSize);
  let n = textureSampleLevel(srcTex, samp, uv + vec2f(0.0,        -invTexSize.y), 0.0).rgb;
  let s = textureSampleLevel(srcTex, samp, uv + vec2f(0.0,         invTexSize.y), 0.0).rgb;
  let e = textureSampleLevel(srcTex, samp, uv + vec2f( invTexSize.x, 0.0), 0.0).rgb;
  let w = textureSampleLevel(srcTex, samp, uv + vec2f(-invTexSize.x, 0.0), 0.0).rgb;
  let mn = min(min(n, s), min(e, w));
  let mx = max(max(n, s), max(e, w));
  let amp = clamp(min(mn, vec3f(1.0) - mx) / max(mx, vec3f(0.001)), vec3f(0.0), vec3f(1.0));
  let strength = sqrt(amp) * 0.4;
  let highpass = upsampled * 4.0 - (n + s + e + w);
  let sharpened = upsampled + highpass * strength * 0.25;
  return vec4f(max(sharpened, vec3f(0.0)), 1.0);
}
`;

const COMPOSITE_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var matTex: texture_2d<f32>;
@group(0) @binding(3) var aoTex: texture_2d<f32>;
@group(0) @binding(4) var bloomTex: texture_2d<f32>;
@group(0) @binding(5) var dofTex: texture_2d<f32>;
@group(0) @binding(6) var motionTex: texture_2d<f32>;
@group(0) @binding(7) var normTex: texture_2d<f32>;
@group(0) @binding(8) var shaftsTex: texture_2d<f32>;
@group(0) @binding(9) var emissiveTex: texture_2d<f32>;
@group(0) @binding(10) var emissiveEffectsTex: texture_2d<f32>;
@group(0) @binding(11) var reflectionSceneTex: texture_2d<f32>;
@group(0) @binding(12) var environmentTex: texture_2d<f32>;
@group(0) @binding(13) var environmentSampler: sampler;
${FULLSCREEN_VS_WGSL}
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + vec3f(0.03))) / (x * (2.43 * x + vec3f(0.59)) + vec3f(0.14)), vec3f(0), vec3f(1));
}
fn reinhard(x: vec3f) -> vec3f {
  return x / (x + vec3f(1.0));
}
fn filmic(x: vec3f) -> vec3f {
  let y = max(vec3f(0.0), x - vec3f(0.004));
  return (y * (6.2 * y + vec3f(0.5))) / (y * (6.2 * y + vec3f(1.7)) + vec3f(0.06));
}
fn tonemapColor(x: vec3f, tonemapperIndex: f32) -> vec3f {
  if (tonemapperIndex > 1.5) {
    return clamp(reinhard(x), vec3f(0.0), vec3f(1.0));
  }
  if (tonemapperIndex > 0.5) {
    return clamp(filmic(x), vec3f(0.0), vec3f(1.0));
  }
  return aces(x);
}
fn hash12(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}
fn sampleEmissiveEffects(uv: vec2f) -> vec3f {
  if (frame.emissiveEffectsEnabled < 0.5) {
    return vec3f(0.0);
  }
  let blurAmount = max(0.0, frame.emissiveEffectsBlur);
  if (blurAmount <= 0.001) {
    return max(vec3f(0.0), textureSample(emissiveEffectsTex, samp, uv).xyz);
  }
  let pixel = vec2f(1.0 / max(1.0, frame.width), 1.0 / max(1.0, frame.height));
  let offset = pixel * blurAmount;
  let center = textureSample(emissiveEffectsTex, samp, uv).xyz * 0.227027;
  var axis = vec2f(1.0, 0.0);
  var accum = center;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv + axis * offset * 1.384615, vec2f(0.0), vec2f(1.0))).xyz * 0.316216;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv - axis * offset * 1.384615, vec2f(0.0), vec2f(1.0))).xyz * 0.316216;
  axis = vec2f(0.0, 1.0);
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv + axis * offset * 1.384615, vec2f(0.0), vec2f(1.0))).xyz * 0.316216;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv - axis * offset * 1.384615, vec2f(0.0), vec2f(1.0))).xyz * 0.316216;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv + vec2f(1.0, 1.0) * offset * 3.230769, vec2f(0.0), vec2f(1.0))).xyz * 0.070270;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv + vec2f(-1.0, 1.0) * offset * 3.230769, vec2f(0.0), vec2f(1.0))).xyz * 0.070270;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv + vec2f(1.0, -1.0) * offset * 3.230769, vec2f(0.0), vec2f(1.0))).xyz * 0.070270;
  accum += textureSample(emissiveEffectsTex, samp, clamp(uv + vec2f(-1.0, -1.0) * offset * 3.230769, vec2f(0.0), vec2f(1.0))).xyz * 0.070270;
  return max(vec3f(0.0), accum);
}
fn sampleEnvironmentMap(rayDir: vec3f) -> vec3f {
  let dir = normalize(rayDir);
  // Equirectangular spherical UVs. u sweeps longitude (with a +PI offset to
  // match SkySphere's geometry orientation) and v maps from top (+Y) to bottom (-Y).
  let u = atan2(dir.z, dir.x) / (2.0 * 3.14159265) + 0.5;
  let v = clamp(0.5 - asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265, 0.0, 1.0);
  return textureSampleLevel(environmentTex, environmentSampler, vec2f(u, v), 0.0).xyz * frame.environmentIntensity;
}
fn sampleCompositeEnvironment(rayDir: vec3f) -> vec3f {
  if (frame.environmentEnabled > 0.5) {
    return sampleEnvironmentMap(rayDir);
  }
  if (frame.skyHorizonFogInfluence < 0.0) {
    return vec3f(0.0);
  }
  let horizon = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  let sky = mix(frame.skyColorBelowHorizon, frame.skyColorAboveHorizon, horizon);
  let ground = mix(vec3f(0.02, 0.022, 0.024), vec3f(0.08, 0.085, 0.09), clamp(-rayDir.y * 0.9, 0.0, 1.0)) + vec3f(frame.skyGroundLift, frame.skyGroundLift, frame.skyGroundLift);
  let sunDir = normalize(vec3f(0.35, 0.82, 0.44));
  let sun = pow(max(dot(rayDir, sunDir), 0.0), 180.0);
  return mix(ground, sky, smoothstep(frame.skyHorizonBlendStart, frame.skyHorizonBlendEnd, rayDir.y)) + vec3f(1.1, 1.0, 0.92) * sun * 1.2;
}
fn projectWorldToUv(worldPosition: vec3f) -> vec2f {
  let toPoint = worldPosition - frame.cameraPosition;
  let z = dot(toPoint, frame.cameraForward);
  if (z <= 0.0001) {
    return vec2f(-1.0, -1.0);
  }

  let x = dot(toPoint, frame.cameraRight);
  let y = dot(toPoint, frame.cameraUp);
  let tanFov = tan(frame.cameraFovY * 0.5);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let ndcX = x / (z * aspect * max(0.0001, tanFov));
  let ndcY = y / (z * max(0.0001, tanFov));
  let uv = vec2f(ndcX, ndcY) * 0.5 + vec2f(0.5);
  // Composite texture sampling uses Y-flipped UVs (sampleUv), so projected
  // world-space points must be converted into the same convention.
  return vec2f(uv.x, 1.0 - uv.y);
}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  let matInfo = textureSample(matTex, samp, sampleUv);
  let normalInfo = textureSample(normTex, samp, sampleUv);
  let normal = normalize(normalInfo.xyz * 2.0 - vec3f(1.0));
  let packedRefraction = u32(round(clamp(matInfo.x, 0.0, 1.0) * 1048575.0));
  let ior = 1.0 + (f32(packedRefraction & 127u) / 127.0) * 1.5;
  let refractionSteps = 1.0 + (f32((packedRefraction >> 7u) & 31u) / 31.0) * (${REFRACTION_MARCH_STEPS_MAX_F} - 1.0);
  let refractionDepthBias = 0.0005 + (f32((packedRefraction >> 12u) & 255u) / 255.0) * 0.0395;
  let depthProxy = clamp(matInfo.y, 0.0, 1.0);
  let ao = select(1.0, textureSample(aoTex, samp, sampleUv).x, frame.aoEnabled > 0.5);
  let dof = textureSample(dofTex, samp, sampleUv).xyz;
  let motion = select(dof, textureSample(motionTex, samp, sampleUv).xyz, frame.motionBlurEnabled > 0.5);
  let transmission = clamp(normalInfo.w, 0.0, 1.0);
  let roughness = clamp(matInfo.z, 0.0, 1.0);
  let metallic = clamp(matInfo.w, 0.0, 1.0);
  let ndc = sampleUv * 2.0 - vec2f(1.0);
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let tanFov = tan(frame.cameraFovY * 0.5);
  let viewDir = normalize(
    frame.cameraForward +
    frame.cameraRight * (ndc.x * aspect * tanFov) +
    frame.cameraUp * (ndc.y * tanFov)
  );
  let viewToCamera = -viewDir;
  let nDotV = clamp(dot(normal, viewToCamera), 0.0, 1.0);
  let fresnelPow = pow(1.0 - nDotV, 5.0);
  let f0Dielectric = pow((ior - 1.0) / max(1.001, ior + 1.0), 2.0);
  let fresnel = f0Dielectric + (1.0 - f0Dielectric) * fresnelPow;

  let worldPosition = frame.cameraPosition + viewDir * (depthProxy * frame.cameraFar);

  // Reflection mode: 0 = none, 1 = probe/planar.
  let probeDir = reflect(viewDir, normal);
  let environmentProbe = sampleCompositeEnvironment(probeDir);
  let dielectricProbeWeight = smoothstep(0.18, 0.9, transmission) * (1.0 - metallic) * 0.28;
  let metallicProbeWeight = metallic * (1.0 - roughness * 0.82) * (0.55 + 0.45 * fresnel);
  let baseProbeWeight = clamp(max(dielectricProbeWeight, metallicProbeWeight), 0.0, 0.92);
  var reflectionColor = motion;

  if (frame.reflectionMode > 0.5) {
    let environmentBaseWeight = baseProbeWeight * max(0.0, frame.probeReflectionStrength) * 0.1;
    var reflectionAccum = environmentProbe * environmentBaseWeight;
    var reflectionWeight = environmentBaseWeight;

    for (var probeIndex = 0; probeIndex < ${MAX_REFLECTION_PROBES}; probeIndex = probeIndex + 1) {
      if (f32(probeIndex) >= frame.reflectionProbeCount) {
        break;
      }
      let probe = frame.reflectionProbePositionRadius[probeIndex];
      let probeTintStrength = frame.reflectionProbeTintStrength[probeIndex];
      let probeRadius = max(0.001, probe.w);
      let distanceToProbe = distance(worldPosition, probe.xyz);
      if (distanceToProbe > probeRadius) {
        continue;
      }
      // Trace from the shaded surface along the reflected ray to the probe boundary.
      // Sampling from probe-center direction biases heavily toward sky-only results.
      let toProbeCenter = worldPosition - probe.xyz;
      let sphereB = dot(toProbeCenter, probeDir);
      let sphereC = dot(toProbeCenter, toProbeCenter) - probeRadius * probeRadius;
      let sphereH = sphereB * sphereB - sphereC;
      if (sphereH <= 0.0) {
        continue;
      }
      let probeHitDistance = max(0.0, -sphereB + sqrt(sphereH));
      let probeSamplePosition = worldPosition + probeDir * probeHitDistance;
      let probeUv = projectWorldToUv(probeSamplePosition);
      if (probeUv.x < 0.0 || probeUv.x > 1.0 || probeUv.y < 0.0 || probeUv.y > 1.0) {
        continue;
      }
      let attenuation = 1.0 - clamp(distanceToProbe / probeRadius, 0.0, 1.0);
      var probeWeight =
        baseProbeWeight *
        attenuation *
        max(0.0, probeTintStrength.w) *
        max(0.0, frame.probeReflectionStrength);
      if (probeWeight <= 0.0001) {
        continue;
      }
      let probeEdgeDistance = min(min(probeUv.x, 1.0 - probeUv.x), min(probeUv.y, 1.0 - probeUv.y));
      let probeEdgeDistance01 = clamp(probeEdgeDistance * 2.0, 0.0, 1.0);
      let probeEdgeFadeStart = clamp(frame.reflectionEdgeFadeStart, 0.0, 0.999);
      let probeEdgeFadeEnd = clamp(max(probeEdgeFadeStart + 0.001, frame.reflectionEdgeFadeEnd), 0.001, 1.0);
      let probeEdgeFade = smoothstep(probeEdgeFadeStart, probeEdgeFadeEnd, probeEdgeDistance01);
      probeWeight *= probeEdgeFade;
      if (probeWeight <= 0.0001) {
        continue;
      }
      let probeTint = max(vec3f(0.0), probeTintStrength.xyz);
      let probeColor = textureSampleLevel(reflectionSceneTex, samp, probeUv, 0.0).xyz * probeTint;
      reflectionAccum += probeColor * probeWeight;
      reflectionWeight += probeWeight;
    }

    for (var planarIndex = 0; planarIndex < ${MAX_PLANAR_REFLECTIONS}; planarIndex = planarIndex + 1) {
      if (f32(planarIndex) >= frame.planarReflectionCount) {
        break;
      }
      let plane = frame.planarReflectionNormalOffset[planarIndex];
      let planeNormal = normalize(plane.xyz);
      let planeDistance = dot(planeNormal, worldPosition) + plane.w;
      let reflectedPosition = worldPosition - 2.0 * planeDistance * planeNormal;
      let planarUv = projectWorldToUv(reflectedPosition);
      if (planarUv.x < 0.0 || planarUv.x > 1.0 || planarUv.y < 0.0 || planarUv.y > 1.0) {
        continue;
      }
      let planeParams = frame.planarReflectionParams[planarIndex];
      let fadeStart = min(planeParams.x, planeParams.y);
      let fadeEnd = max(planeParams.x, planeParams.y);
      let planeDistanceAbs = abs(planeDistance);
      let planarReceiverDistanceCutoff = max(0.18, fadeStart + 0.28);
      if (planeDistanceAbs > planarReceiverDistanceCutoff) {
        continue;
      }
      var fade = 1.0;
      if (fadeEnd > fadeStart + 0.0001) {
        fade = 1.0 - smoothstep(fadeStart, fadeEnd, planeDistanceAbs);
      }
      let receiverPlanarity = smoothstep(0.93, 0.995, abs(dot(normal, planeNormal)));
      // Keep planar reflections anchored to surfaces that are actually near the plane.
      // This avoids small upright "ghost" insets on floating curved objects.
      let nearPlaneStart = max(0.02, fadeStart + 0.05);
      let nearPlaneEnd = max(nearPlaneStart + 0.05, fadeStart + 0.45);
      let receiverNearPlane = 1.0 - smoothstep(nearPlaneStart, nearPlaneEnd, planeDistanceAbs);
      let planarWeight =
        baseProbeWeight *
        fade *
        receiverPlanarity *
        receiverNearPlane *
        max(0.0, planeParams.z) *
        max(0.0, frame.planarReflectionStrength);
      if (planarWeight <= 0.0001) {
        continue;
      }
      let planarColor = textureSampleLevel(reflectionSceneTex, samp, planarUv, 0.0).xyz;
      reflectionAccum += planarColor * planarWeight;
      reflectionWeight += planarWeight;
    }

    if (reflectionWeight > 0.0001) {
      let reflectionResolved = reflectionAccum / reflectionWeight;
      reflectionColor = mix(motion, reflectionResolved, clamp(reflectionWeight, 0.0, 0.85));
    }
  }

  // Refract the scene color behind transparent surfaces using a screen-space UV warp.
  let refractMask = transmission;
  let distortion =
    (0.0024 + (ior - 1.0) * 0.012 + (1.0 - roughness) * 0.018) *
    refractMask *
    clamp(1.0 - depthProxy * 0.55, 0.35, 1.0);
  let refractDir = normalize(vec2f(normal.x + 0.0001, -(normal.y + 0.0001)));
  var refractUv = vec2f(
    clamp(sampleUv.x + refractDir.x * distortion, 0.0, 1.0),
    clamp(sampleUv.y + refractDir.y * distortion, 0.0, 1.0),
  );
  let baseRefractMat = textureSample(matTex, samp, refractUv);
  var refractDepth = clamp(baseRefractMat.y, 0.0, 1.0);
  let backgroundDepthBias = max(refractionDepthBias, distortion * 0.65);
  var hitWeight = smoothstep(depthProxy + backgroundDepthBias, depthProxy + backgroundDepthBias * 2.6, refractDepth);
  let refractEdgeDistance = min(min(refractUv.x, 1.0 - refractUv.x), min(refractUv.y, 1.0 - refractUv.y));
  let refractEdgeDistance01 = clamp(refractEdgeDistance * 2.0, 0.0, 1.0);
  let refractEdgeFadeStart = clamp(frame.reflectionEdgeFadeStart, 0.0, 0.999);
  let refractEdgeFadeEnd = clamp(max(refractEdgeFadeStart + 0.001, frame.reflectionEdgeFadeEnd), 0.001, 1.0);
  let refractEdgeFade = smoothstep(refractEdgeFadeStart, refractEdgeFadeEnd, refractEdgeDistance01);
  hitWeight *= refractEdgeFade;
  for (var step = 1; step <= ${REFRACTION_MARCH_STEPS_MAX}; step = step + 1) {
    let stepF = f32(step);
    let t = stepF / ${REFRACTION_MARCH_STEPS_MAX_F};
    let stepMask = select(0.0, 1.0, stepF <= refractionSteps);
    let marchUv = vec2f(
      clamp(sampleUv.x + refractDir.x * distortion * (1.05 + t * 3.8), 0.0, 1.0),
      clamp(sampleUv.y + refractDir.y * distortion * (1.05 + t * 3.8), 0.0, 1.0),
    );
    let marchDepth = clamp(textureSample(matTex, samp, marchUv).y, 0.0, 1.0);
    let marchBias = backgroundDepthBias * (0.75 + t * 1.5);
    let marchEdgeDistance = min(min(marchUv.x, 1.0 - marchUv.x), min(marchUv.y, 1.0 - marchUv.y));
    let marchEdgeDistance01 = clamp(marchEdgeDistance * 2.0, 0.0, 1.0);
    let marchEdgeFade = smoothstep(refractEdgeFadeStart, refractEdgeFadeEnd, marchEdgeDistance01);
    let marchHit = smoothstep(depthProxy + marchBias, depthProxy + marchBias * 2.4, marchDepth) * stepMask * marchEdgeFade;
    let capture = (1.0 - hitWeight) * marchHit;
    refractUv = mix(refractUv, marchUv, capture);
    refractDepth = mix(refractDepth, marchDepth, capture);
    hitWeight = clamp(hitWeight + capture, 0.0, 1.0);
  }
  let refracted = textureSample(motionTex, samp, refractUv).xyz + textureSample(emissiveTex, samp, refractUv).xyz;
  let thickness = clamp((refractDepth - depthProxy) / max(0.001, 1.0 - depthProxy), 0.0, 1.0);
  let backgroundMask = hitWeight * smoothstep(0.0015, 0.1, refractDepth - depthProxy) * smoothstep(0.004, 0.32, thickness) * refractEdgeFade;
  let metallicReflectionBoost = metallic * (1.0 - transmission);
  let dielectricGlassMask = smoothstep(0.18, 0.9, transmission) * (1.0 - metallic);
  let dielectricGlassReflectivity = dielectricGlassMask * (0.06 + fresnelPow * 0.16) * (1.0 - roughness * 0.45);
  let baseDielectricReflection = fresnel + dielectricGlassReflectivity;
  let reflectionEnergy = clamp(mix(baseDielectricReflection, 1.0, metallicReflectionBoost * 0.85), 0.02, 0.92);
  let transmissionDampen = 1.0 - dielectricGlassReflectivity * 0.35;
  let transmissionMix = clamp(refractMask * (1.0 - reflectionEnergy) * backgroundMask * transmissionDampen, 0.0, 0.9);
  let transmissionFallback = clamp(refractMask * (1.0 - reflectionEnergy) * (1.0 - backgroundMask) * 0.35, 0.0, 0.35);
  reflectionColor = mix(reflectionColor, refracted, transmissionMix);
  reflectionColor = mix(reflectionColor, motion, transmissionFallback);

  let bloom = select(vec3f(0), textureSample(bloomTex, samp, sampleUv).xyz, frame.bloomEnabled > 0.5);
  let shafts = textureSample(shaftsTex, samp, sampleUv).xyz;
  let emissiveEffects = sampleEmissiveEffects(sampleUv);
  let emissive = textureSample(emissiveTex, samp, sampleUv).xyz;
  let bloomMix = 0.2 + max(0.0, frame.bloomIntensity) * 0.55;
  var col = reflectionColor * ao + bloom * bloomMix + shafts + emissiveEffects;

  if (frame.debugView > 0.5 && frame.debugView < 1.5) {
    // bloom: bloom contribution (tonemapped for display).
    let b = max(vec3f(0.0), textureSample(bloomTex, samp, sampleUv).xyz);
    return vec4f(aces(b), 1.0);
  }

  if (frame.debugView > 1.5 && frame.debugView < 2.5) {
    // clusters: synthetic cluster-tile overlay.
    let clusterTile = vec2f(max(1.0, frame.clusterTileX), max(1.0, frame.clusterTileY));
    let clusterCoord = floor(sampleUv * vec2f(frame.width, frame.height) / clusterTile);
    let clusterDensity = hash12(clusterCoord);
    let clusterColor = vec3f(0.1 + clusterDensity * 0.85, 0.1, 0.35 + (1.0 - clusterDensity) * 0.55);
    let edge = step(0.985, fract(sampleUv.x * frame.width / clusterTile.x)) + step(0.985, fract(sampleUv.y * frame.height / clusterTile.y));
    let gridMix = clamp(edge, 0.0, 1.0);
    let depthFade = clamp(1.0 - depthProxy * 0.85, 0.25, 1.0);
    let sceneBase = clamp(col * 0.9 + vec3f(0.03), vec3f(0.0), vec3f(1.0));
    let debugTint = mix(clusterColor, vec3f(0.98, 0.98, 1.0), gridMix * 0.65) * depthFade;
    let debugColor = mix(sceneBase, debugTint, 0.6);
    return vec4f(debugColor, 1);
  }

  if (frame.debugView > 2.5 && frame.debugView < 3.5) {
    // deferred-lighting: lit scene color before composite/tonemap.
    return vec4f(aces(max(motion, vec3f(0.0))), 1.0);
  }

  if (frame.debugView > 3.5 && frame.debugView < 4.5) {
    // emissive: raw emissive material output.
    return vec4f(aces(max(emissive, vec3f(0.0))), 1.0);
  }

  if (frame.debugView > 4.5 && frame.debugView < 5.5) {
    // emissive-trails: accumulated emissive history.
    let trails = max(vec3f(0.0), textureSample(emissiveEffectsTex, samp, sampleUv).xyz);
    return vec4f(aces(trails), 1.0);
  }

  if (frame.debugView > 5.5 && frame.debugView < 6.5) {
    // gbuffer-depth: linearized depth proxy as grayscale.
    let d = clamp(depthProxy, 0.0, 1.0);
    return vec4f(vec3f(d), 1.0);
  }

  if (frame.debugView > 6.5 && frame.debugView < 7.5) {
    // gbuffer-normals: visualize world-space normals encoded as RGB.
    let n = normal * 0.5 + vec3f(0.5);
    return vec4f(clamp(n, vec3f(0.0), vec3f(1.0)), 1.0);
  }

  if (frame.debugView > 7.5 && frame.debugView < 8.5) {
    // light-shafts: volumetric god-ray contribution.
    let s = max(vec3f(0.0), textureSample(shaftsTex, samp, sampleUv).xyz);
    return vec4f(aces(s), 1.0);
  }

  if (frame.debugView > 8.5 && frame.debugView < 9.5) {
    // lights: synthetic light-density heat overlay.
    let lightHeat = clamp(dot(col + bloom, vec3f(0.2126, 0.7152, 0.0722)) * 2.0, 0.0, 1.0);
    let heat = vec3f(0.15 + lightHeat * 0.8, 0.2 + (1.0 - lightHeat) * 0.45, 0.1);
    return vec4f(heat, 1);
  }

  if (frame.debugView > 9.5 && frame.debugView < 10.5) {
    // metallic
    return vec4f(vec3f(metallic), 1.0);
  }

  if (frame.debugView > 10.5 && frame.debugView < 11.5) {
    // reflection: reflection probe scene texture.
    let r = max(vec3f(0.0), textureSample(reflectionSceneTex, samp, sampleUv).xyz);
    return vec4f(aces(r), 1.0);
  }

  if (frame.debugView > 11.5 && frame.debugView < 12.5) {
    // roughness
    return vec4f(vec3f(roughness), 1.0);
  }

  if (frame.debugView > 12.5 && frame.debugView < 13.5) {
    // shadows: synthetic shadow-strength overlay.
    let sceneLuma = dot(motion, vec3f(0.2126, 0.7152, 0.0722));
    let shadowFromAo = clamp(1.0 - ao, 0.0, 1.0);
    var shadowStrength = clamp(shadowFromAo * 0.75 + (1.0 - sceneLuma) * 0.2 + depthProxy * 0.1, 0.0, 1.0);
    if (frame.shadowsEnabled < 0.5) {
      shadowStrength = shadowStrength * 0.3;
    }
    return vec4f(vec3f(shadowStrength), 1);
  }

  if (frame.debugView > 13.5 && frame.debugView < 14.5) {
    // ssao: raw ambient occlusion factor (1 = unoccluded).
    let aoRaw = textureSample(aoTex, samp, sampleUv).x;
    return vec4f(vec3f(clamp(aoRaw, 0.0, 1.0)), 1.0);
  }

  if (frame.colorGradingEnabled > 0.5) {
    col = col * exp2(frame.exposure);
    let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
    col = vec3f(luma) + (col - vec3f(luma)) * frame.saturation;
    col = (col - vec3f(0.5)) * frame.contrast + vec3f(0.5);
    col += vec3f(frame.temperature * 0.02 + frame.tint * 0.01, -frame.tint * 0.01, -frame.temperature * 0.02);
    return vec4f(tonemapColor(max(col, vec3f(0)), frame.tonemapper), 1);
  }
  return vec4f(clamp(col, vec3f(0), vec3f(1)), 1);
}
`;

const EMISSIVE_EFFECTS_ACCUMULATION_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var emissiveTex: texture_2d<f32>;
@group(0) @binding(3) var historyTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.emissiveEffectsEnabled < 0.5) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  let trailLength = clamp(frame.emissiveTrailLength, 0.0, 0.9995);
  let boost = max(0.0, frame.emissiveEffectsBoost);
  let emissive = max(vec3f(0.0), textureSample(emissiveTex, samp, sampleUv).xyz) * boost;
  let history = max(vec3f(0.0), textureSample(historyTex, samp, sampleUv).xyz);
  let historyWeight = select(0.0, trailLength, frame.emissiveEffectsHistoryReady > 0.5);
  let accumulated = emissive + history * historyWeight;
  return vec4f(max(vec3f(0.0), accumulated), 1.0);
}
`;

const LIGHT_SHAFTS_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var emissiveTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}

const SHAFTS_MAX_SAMPLES: u32 = 512u;

fn luma(v: vec3f) -> f32 {
  return dot(v, vec3f(0.2126, 0.7152, 0.0722));
}

fn sourceSample(uv: vec2f, lod: f32) -> vec3f {
  return textureSampleLevel(emissiveTex, samp, uv, lod).xyz;
}

fn projectSunUv() -> vec2f {
  let sunDir = normalize(frame.keyLightDir);
  let forward = max(0.001, dot(sunDir, frame.cameraForward));
  let aspect = max(1.0, frame.width) / max(1.0, frame.height);
  let tanFov = tan(frame.cameraFovY * 0.5);
  let x = dot(sunDir, frame.cameraRight) / (forward * tanFov * aspect);
  let y = dot(sunDir, frame.cameraUp) / (forward * tanFov);
  return vec2f(0.5 + x * 0.5, 0.5 - y * 0.5);
}

fn radialShafts(sampleUv: vec2f) -> vec3f {
  let sourceUv = projectSunUv();
  let toSource = sourceUv - sampleUv;
  let dist = length(toSource);
  let dir = normalize(toSource + vec2f(1e-5, 1e-5));
  let perp = vec2f(-dir.y, dir.x);
  let pixel = vec2f(1.0 / max(1.0, frame.width), 1.0 / max(1.0, frame.height));
  let steps = u32(clamp(frame.lightShaftsSamples, 4.0, f32(SHAFTS_MAX_SAMPLES)));
  var accum = vec3f(0.0);
  var weightSum = 0.0;
  for (var i: u32 = 0u; i < SHAFTS_MAX_SAMPLES; i = i + 1u) {
    if (i >= steps) {
      break;
    }
    let t = (f32(i) + 0.5) / max(1.0, f32(steps));
    let uv = clamp(sampleUv + toSource * t, vec2f(0.0), vec2f(1.0));
    let blurRadius = (0.75 + t * 2.4) * pixel;
    let lod = t * 1.5;
    let sampleCenter = sourceSample(uv, lod);
    let samplePlus = sourceSample(clamp(uv + perp * blurRadius, vec2f(0.0), vec2f(1.0)), lod);
    let sampleMinus = sourceSample(clamp(uv - perp * blurRadius, vec2f(0.0), vec2f(1.0)), lod);
    let sampleCol = (sampleCenter + samplePlus + sampleMinus) / 3.0;
    let thresholdLo = frame.lightShaftsThreshold * 0.7;
    let thresholdHi = frame.lightShaftsThreshold + 0.25;
    let bright = smoothstep(thresholdLo, thresholdHi, luma(sampleCol));
    let w = exp(-t * max(4.0, frame.lightShaftsDecay));
    accum += sampleCol * bright * w;
    weightSum += w;
  }
  let radialMask = clamp(1.0 - dist, 0.0, 1.0);
  let color = accum / max(0.0001, weightSum);
  return color * frame.lightShaftsIntensity * radialMask;
}

@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.lightShaftsEnabled < 0.5 || frame.lightShaftsIntensity <= 0.0001) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  let shafts = radialShafts(sampleUv);
  return vec4f(max(vec3f(0.0), shafts), 1.0);
}
`;

const LIGHT_SHAFTS_BLUR_HORIZONTAL_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.lightShaftsEnabled < 0.5 || frame.lightShaftsIntensity <= 0.0001) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  // Wide separable Gaussian to hide the discrete radial-march steps from
  // the light-shafts accumulation. 9-tap, ~sigma=3 px, full-res.
  let dims = vec2f(textureDimensions(srcTex));
  let texel = vec2f(1.0 / max(1.0, dims.x), 0.0);
  let radius = 2.0;
  let w0 = 0.227027;
  let w1 = 0.1945946;
  let w2 = 0.1216216;
  let w3 = 0.054054;
  let w4 = 0.016216;
  var col = textureSample(srcTex, samp, sampleUv).xyz * w0;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 1.0).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 1.0).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 2.0).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 2.0).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 3.0).xyz * w3;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 3.0).xyz * w3;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 4.0).xyz * w4;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 4.0).xyz * w4;
  return vec4f(col, 1.0);
}
`;

const LIGHT_SHAFTS_BLUR_VERTICAL_SHADER = /* wgsl */ `
${POST_UNIFORMS_WGSL}
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
${FULLSCREEN_VS_WGSL}
@fragment fn fsMain(in: VsOut) -> @location(0) vec4f {
  let sampleUv = vec2f(in.uv.x, 1.0 - in.uv.y);
  if (frame.lightShaftsEnabled < 0.5 || frame.lightShaftsIntensity <= 0.0001) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  let dims = vec2f(textureDimensions(srcTex));
  let texel = vec2f(0.0, 1.0 / max(1.0, dims.y));
  let radius = 2.0;
  let w0 = 0.227027;
  let w1 = 0.1945946;
  let w2 = 0.1216216;
  let w3 = 0.054054;
  let w4 = 0.016216;
  var col = textureSample(srcTex, samp, sampleUv).xyz * w0;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 1.0).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 1.0).xyz * w1;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 2.0).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 2.0).xyz * w2;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 3.0).xyz * w3;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 3.0).xyz * w3;
  col += textureSample(srcTex, samp, sampleUv + texel * radius * 4.0).xyz * w4;
  col += textureSample(srcTex, samp, sampleUv - texel * radius * 4.0).xyz * w4;
  return vec4f(col, 1.0);
}
`;

export class WebGpuPostGraph {
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly camera: Camera;
  private readonly resources = new FrameResourceStore();
  private readonly stageResources = new FrameResourceStore();
  private width = 0;
  private height = 0;
  /**
   * Internal render-target dimensions = canvas dims * `renderScale`. All
   * scene, lighting, post, and AA passes write at this resolution; the
   * upscale pass blits to the swapchain at `width`/`height`. Equal to
   * `width`/`height` when `renderScale === 1`, in which case the upscale
   * pass is skipped entirely.
   */
  private renderWidth = 0;
  private renderHeight = 0;
  /** Cached effective render scale so we only re-allocate intermediates on change. */
  private renderScale = 1;
  /**
   * Uniform buffer holding the source dimensions for the upscale shader.
   * Distinct from `postUniformBuffer` so the upscaler stays decoupled
   * from the per-frame post uniform layout.
   */
  private readonly upscaleUniformBuffer: GPUBuffer;
  private readonly postUniformBuffer: GPUBuffer;
  private readonly sceneUniformBuffer: GPUBuffer;
  private readonly shadowCasterBuffer: GPUBuffer;
  private readonly pointLightBuffer: GPUBuffer;
  private readonly clusterUniformBuffer: GPUBuffer;
  private clusterRecordBuffer: GPUBuffer;
  private clusterLightIndexBuffer: GPUBuffer;
  private clusterRecordCapacity = 0;
  private clusterLightIndexCapacity = 0;
  private readonly linearSampler: GPUSampler;
  private materialSampler: GPUSampler;
  private readonly whiteTexture: LoadedTexture;
  private readonly whiteTextureArrayView: GPUTextureView;
  private readonly flatNormalTexture: LoadedTexture;
  private readonly ormDefaultTexture: LoadedTexture;
  private readonly textureCache = new Map<string, Promise<LoadedTexture>>();
  private readonly textureArrayCache = new Map<string, Promise<LoadedTexture>>();
    private readonly textureMemoryByCacheKey = new Map<string, number>();
    private readonly textureArrayMemoryByCacheKey = new Map<string, number>();
  private skyPipeline: GPURenderPipeline;
  private scenePipeline: GPURenderPipeline;
  private sceneTransparentPipeline: GPURenderPipeline;
  private sceneInstancedPipeline: GPURenderPipeline;
  private sceneInstancedTransparentPipeline: GPURenderPipeline;
  private sceneInstancedRiggedPipeline: GPURenderPipeline;
  private sceneInstancedRiggedTransparentPipeline: GPURenderPipeline;
  /** Lazy non-default transparent pipelines keyed by blend mode. The 'alpha' variant lives on the field above. */
  private readonly sceneTransparentPipelineExtras = new Map<SceneBlendMode, GPURenderPipeline>();
  // Depth-test-disabled ("always on top") transparent pipelines, keyed by blend mode.
  private readonly sceneTransparentAlwaysOnTopExtras = new Map<SceneBlendMode, GPURenderPipeline>();
  private readonly sceneInstancedTransparentPipelineExtras = new Map<SceneBlendMode, GPURenderPipeline>();
  // Depth-test-disabled ("always on top") instanced transparent pipelines, keyed by blend mode.
  private readonly sceneInstancedTransparentAlwaysOnTopExtras = new Map<SceneBlendMode, GPURenderPipeline>();
  private readonly sceneInstancedRiggedTransparentPipelineExtras = new Map<SceneBlendMode, GPURenderPipeline>();
  private readonly shadowMapPipeline: GPURenderPipeline;
  private readonly shadowMapInstancedPipeline: GPURenderPipeline;
  private readonly shadowMapInstancedRiggedPipeline: GPURenderPipeline;
  private readonly shadowMapInstancedExternalPipeline: GPURenderPipeline;
  private readonly shadowMapInstancedRiggedExternalPipeline: GPURenderPipeline;
  private readonly externalInstancedPipelineCache = new Map<string, GPURenderPipeline>();
  private readonly externalRiggedInstancedPipelineCache = new Map<string, GPURenderPipeline>();
  private readonly aoPipeline: GPURenderPipeline;
  private readonly emissiveEffectsAccumulationPipeline: GPURenderPipeline;
  private readonly bloomPrefilterPipeline: GPURenderPipeline;
  private readonly bloomBlurHorizontalPipeline: GPURenderPipeline;
  private readonly bloomBlurVerticalPipeline: GPURenderPipeline;
  private readonly dofPrefilterPipeline: GPURenderPipeline;
  private readonly dofBlurHorizontalPipeline: GPURenderPipeline;
  private readonly dofBlurVerticalCombinePipeline: GPURenderPipeline;
  private readonly motionBlurPipeline: GPURenderPipeline;
  private readonly lightShaftsPipeline: GPURenderPipeline;
  private readonly lightShaftsBlurHorizontalPipeline: GPURenderPipeline;
  private readonly lightShaftsBlurVerticalPipeline: GPURenderPipeline;
  private readonly compositePipeline: GPURenderPipeline;
  private readonly fxaaPipeline: GPURenderPipeline;
  private readonly smaaPipeline: GPURenderPipeline;
  private readonly presentPipeline: GPURenderPipeline;
  /**
   * HDR-format twins of the AA / present pipelines used when the AA pass
   * writes into the rgba16float `aa-output` intermediate ahead of the
   * upscale blit. WebGPU requires the pipeline's color target format to
   * exactly match the render-pass attachment format, so we keep both.
   */
  private readonly fxaaPipelineHdr: GPURenderPipeline;
  private readonly smaaPipelineHdr: GPURenderPipeline;
  private readonly presentPipelineHdr: GPURenderPipeline;
  private readonly upscalePipeline: GPURenderPipeline;
  private skyBindGroup: GPUBindGroup | null = null;
  private aoBindGroup: GPUBindGroup | null = null;
  private bloomPrefilterBindGroup: GPUBindGroup | null = null;
  private bloomBlurHorizontalBindGroup: GPUBindGroup | null = null;
  private bloomBlurHorizontalIterBindGroup: GPUBindGroup | null = null;
  private bloomBlurVerticalBindGroup: GPUBindGroup | null = null;
  private dofPrefilterBindGroup: GPUBindGroup | null = null;
  private dofBlurHorizontalBindGroup: GPUBindGroup | null = null;
  private dofBlurVerticalCombineBindGroup: GPUBindGroup | null = null;
  private motionBlurBindGroup: GPUBindGroup | null = null;
  private lightShaftsBindGroup: GPUBindGroup | null = null;
  private lightShaftsBlurHorizontalBindGroup: GPUBindGroup | null = null;
  private lightShaftsBlurVerticalBindGroup: GPUBindGroup | null = null;
  private compositeBindGroup: GPUBindGroup | null = null;
  private fxaaBindGroup: GPUBindGroup | null = null;
  private smaaBindGroup: GPUBindGroup | null = null;
  private presentBindGroup: GPUBindGroup | null = null;
  private fxaaBindGroupHdr: GPUBindGroup | null = null;
  private smaaBindGroupHdr: GPUBindGroup | null = null;
  private presentBindGroupHdr: GPUBindGroup | null = null;
  private upscaleBindGroup: GPUBindGroup | null = null;
  private shadowMapFrameGroupMesh: GPUBindGroup | null = null;
  private shadowMapFrameGroupInstanced: GPUBindGroup | null = null;
  private shadowMapFrameGroupInstancedExternal: GPUBindGroup | null = null;
  private shadowMapFrameGroupInstancedRigged: GPUBindGroup | null = null;
  private shadowMapFrameGroupInstancedRiggedExternal: GPUBindGroup | null = null;
  private sceneFrameGroupOpaque: GPUBindGroup | null = null;
  private sceneFrameGroupTransparent: GPUBindGroup | null = null;
  /** Frame bind groups for non-default transparent pipelines, rebuilt with the alpha frame group. */
  private readonly sceneFrameGroupTransparentExtras = new Map<GPURenderPipeline, GPUBindGroup>();
  private sceneFrameGroupTransparentEntries: GPUBindGroupEntry[] | null = null;
  private sceneFrameGroupVersion = -1;
  private clusterBufferVersion = 0;
  private readonly instancedFrameGroupCache = new Map<GPURenderPipeline, GPUBindGroup>();
  private instancedFrameGroupVersion = -1;
  private gpuMeshes: GpuMesh[] = [];
  private readonly gpuMeshCache = new Map<SceneMeshInstance, GpuMesh>();
  private gpuInstancedMeshes: GpuInstancedMesh[] = [];
  private readonly gpuInstancedMeshCache = new Map<SceneInstancedMesh, GpuInstancedMesh>();
  private sceneTextureLibrary: Record<string, string> = {};
  private sceneTextureArrayLibrary: Record<string, string[]> = {};
  private dynamicTextureSources: Record<string, DynamicTextureSource> = {};
  private readonly dynamicTextures = new Map<string, DynamicTextureEntry>();
  /** Mip-generation render pipelines, cached per texture format. */
  private readonly mipmapPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private mipmapSampler: GPUSampler | null = null;
  private sceneDirectionalLightingEnabled = true;
  private sceneDirectionalLightingIntensity = 1;
  private sceneKeyLightDirection: [number, number, number] | null = null;
  private sceneKeyLightSourceSize = 1;
  private sceneShadowMapBiasOverride: number | null = null;
  private sceneShadowMapSoftnessOverride: number | null = null;
  private scenePointLights: Array<{
    type: 'point' | 'spot' | 'area';
    position: [number, number, number];
    color: [number, number, number];
    intensity: number;
    range: number;
    castsShadows: boolean;
    direction: [number, number, number];
    spotInnerConeCos: number;
    spotOuterConeCos: number;
    areaSize: [number, number];
  }> = [];
  private sceneReflectionProbes: NonNullable<RenderScene['reflectionProbes']> = [];
  private scenePlanarReflections: NonNullable<RenderScene['planarReflections']> = [];
  private environmentMapEnabled = false;
  private environmentMapIntensity = 1;
  private environmentMapTextureId: string | null = null;
  private environmentMapView: GPUTextureView | null = null;
  private environmentSampler: GPUSampler;
  private previousCameraPosition: [number, number, number] | null = null;
  private previousCameraForward: [number, number, number] | null = null;
  private readonly shaderOverrides: WebGpuPostGraphShaderOverrides;
  private readonly stageFailurePolicy: WebGpuStageFailurePolicy;
  private readonly stageCpuBudgetMs: number;
  private readonly warnOnExternalLayoutMismatch: boolean;
  private readonly stageMap = new Map<WebGpuStageInjectionPoint, RegisteredWebGpuStage[]>();
  private stageRegistrationCounter = 0;
  private disposed = false;
  /**
   * Live LOD config snapshot. `mipLodBias` and `maxAnisotropy` are read
   * once at construction (sampler creation), but `maxTextureSize` and
   * `preferCompressedTextures` are read at every texture upload, so HUD
   * edits affect newly loaded assets without requiring a renderer
   * reload. Cached textures are not re-uploaded.
   */
  private lodConfig: LodConfig;
  /**
   * Compressed texture families the device advertises via
   * `GPUDevice.features`. Computed once in the constructor and exposed
   * via `getSupportedCompressedTextureFamilies()` for HUD display.
   */
  private readonly supportedCompressedFamilies: ReadonlySet<CompressedTextureFamily>;
  private emissiveAccumReadIsA = true;
  private emissiveAccumInitialized = false;
  private readonly postDataScratch = new Float32Array(POST_UNIFORM_FLOAT_COUNT);
  private readonly sceneUniformScratch = new Float32Array(SCENE_UNIFORM_FLOAT_COUNT);
  private readonly shadowCasterScratch = new Float32Array(SHADOW_CASTER_FLOAT_COUNT);
  private readonly pointLightScratch = new Float32Array(POINT_LIGHT_FLOAT_COUNT);
  private instancedPackScratch = new Float32Array(INSTANCE_STRIDE_FLOAT_COUNT);
  private readonly materialDataScratch = new Float32Array(MATERIAL_UNIFORM_FLOAT_COUNT);
  private instancedMaterialTableScratch = new Float32Array(INSTANCED_MATERIAL_RECORD_FLOAT_COUNT);
  private readonly clusterAssignmentScratch = createClusterAssignmentScratch();
  private readonly shadowMapUniformBuffer: GPUBuffer;
  private readonly rigPaletteFallbackBuffer: GPUBuffer;
  private shadowMapTexture: TextureHandle;
  private readonly shadowMapFallbackTexture: TextureHandle;
  private shadowMapResolution = 1024;

  constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    camera: Camera,
    options?: WebGpuPostGraphOptions,
  ) {
    this.device = device;
    this.context = context;
    this.format = format;
    this.camera = camera;
    this.shaderOverrides = options?.shaderOverrides ?? {};
    this.stageFailurePolicy = options?.stageFailurePolicy ?? 'skip-stage';
    this.lodConfig = options?.lod ?? DEFAULT_LOD_CONFIG;
    this.supportedCompressedFamilies = detectSupportedCompressedFamilies(device);
    this.stageCpuBudgetMs = Math.max(0, options?.stageCpuBudgetMs ?? 0);
    this.warnOnExternalLayoutMismatch = options?.warnOnExternalLayoutMismatch ?? true;
    this.postUniformBuffer = device.createBuffer({ size: POST_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.upscaleUniformBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sceneUniformBuffer = device.createBuffer({ size: SCENE_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.shadowCasterBuffer = device.createBuffer({ size: SHADOW_CASTER_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pointLightBuffer = device.createBuffer({ size: POINT_LIGHT_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.clusterUniformBuffer = device.createBuffer({ size: CLUSTER_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.shadowMapUniformBuffer = device.createBuffer({ size: SHADOW_MAP_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.rigPaletteFallbackBuffer = device.createBuffer({
      size: 16 * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      this.rigPaletteFallbackBuffer,
      0,
      new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]),
    );
    this.clusterRecordBuffer = device.createBuffer({ size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.clusterLightIndexBuffer = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.clusterRecordCapacity = 2;
    this.clusterLightIndexCapacity = 1;
    this.linearSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.materialSampler = device.createSampler(buildMaterialSamplerDescriptor(this.lodConfig));
    this.environmentSampler = device.createSampler(buildEnvironmentSamplerDescriptor(this.lodConfig));
    this.whiteTexture = this.createSolidTexture(255, 255, 255, 255, 'rgba8unorm-srgb');
    this.whiteTextureArrayView = this.createSingleLayerArrayView(this.whiteTexture.texture);
    this.flatNormalTexture = this.createSolidTexture(128, 128, 255, 255, 'rgba8unorm');
    this.ormDefaultTexture = this.createSolidTexture(255, 255, 255, 255, 'rgba8unorm');
    this.shadowMapFallbackTexture = this.createDepthTexture(this.shadowMapResolution);
    this.shadowMapTexture = this.shadowMapFallbackTexture;
    this.skyPipeline = this.createSkyPipeline();
    this.scenePipeline = this.createScenePipeline(false);
    this.sceneTransparentPipeline = this.createScenePipeline(true);
    this.sceneInstancedPipeline = this.createSceneInstancedPipeline(false);
    this.sceneInstancedTransparentPipeline = this.createSceneInstancedPipeline(true);
    this.sceneInstancedRiggedPipeline = this.createSceneInstancedRiggedPipeline(false);
    this.sceneInstancedRiggedTransparentPipeline = this.createSceneInstancedRiggedPipeline(true);
    this.shadowMapPipeline = this.createShadowMapPipeline();
    this.shadowMapInstancedPipeline = this.createShadowMapInstancedPipeline();
    this.shadowMapInstancedRiggedPipeline = this.createShadowMapInstancedRiggedPipeline();
    this.shadowMapInstancedExternalPipeline = this.createShadowMapInstancedExternalPipeline();
    this.shadowMapInstancedRiggedExternalPipeline = this.createShadowMapInstancedRiggedExternalPipeline();
    this.aoPipeline = this.createPostPipeline(this.resolveShaderCode('ambientOcclusion', AO_SHADER), 'r8unorm');
    this.emissiveEffectsAccumulationPipeline = this.createPostPipeline(this.resolveShaderCode('emissiveEffectsAccumulation', EMISSIVE_EFFECTS_ACCUMULATION_SHADER), 'rgba16float');
    this.bloomPrefilterPipeline = this.createPostPipeline(this.resolveShaderCode('bloomPrefilter', BLOOM_PREFILTER_SHADER), 'rgba16float');
    this.bloomBlurHorizontalPipeline = this.createPostPipeline(this.resolveShaderCode('bloomBlurHorizontal', BLOOM_BLUR_HORIZONTAL_SHADER), 'rgba16float');
    this.bloomBlurVerticalPipeline = this.createPostPipeline(this.resolveShaderCode('bloomBlurVertical', BLOOM_BLUR_VERTICAL_SHADER), 'rgba16float');
    this.dofPrefilterPipeline = this.createPostPipeline(this.resolveShaderCode('depthOfFieldPrefilter', DOF_PREFILTER_SHADER), 'rgba16float');
    this.dofBlurHorizontalPipeline = this.createPostPipeline(this.resolveShaderCode('depthOfFieldBlurHorizontal', DOF_BLUR_HORIZONTAL_SHADER), 'rgba16float');
    this.dofBlurVerticalCombinePipeline = this.createPostPipeline(this.resolveShaderCode('depthOfFieldBlurVerticalCombine', DOF_BLUR_VERTICAL_COMBINE_SHADER), 'rgba16float');
    this.motionBlurPipeline = this.createPostPipeline(this.resolveShaderCode('motionBlur', MOTION_BLUR_SHADER), 'rgba16float');
    this.lightShaftsPipeline = this.createPostPipeline(this.resolveShaderCode('lightShafts', LIGHT_SHAFTS_SHADER), 'rgba16float');
    this.lightShaftsBlurHorizontalPipeline = this.createPostPipeline(this.resolveShaderCode('lightShaftsBlurHorizontal', LIGHT_SHAFTS_BLUR_HORIZONTAL_SHADER), 'rgba16float');
    this.lightShaftsBlurVerticalPipeline = this.createPostPipeline(this.resolveShaderCode('lightShaftsBlurVertical', LIGHT_SHAFTS_BLUR_VERTICAL_SHADER), 'rgba16float');
    this.compositePipeline = this.createPostPipeline(this.resolveShaderCode('composite', COMPOSITE_SHADER), 'rgba16float');
    this.fxaaPipeline = this.createPostPipeline(this.resolveShaderCode('fxaa', FXAA_SHADER), this.format);
    this.smaaPipeline = this.createPostPipeline(this.resolveShaderCode('smaa', SMAA_SHADER), this.format);
    this.presentPipeline = this.createPostPipeline(this.resolveShaderCode('present', PRESENT_TEXTURE_SHADER), this.format);
    this.fxaaPipelineHdr = this.createPostPipeline(this.resolveShaderCode('fxaa', FXAA_SHADER), 'rgba16float');
    this.smaaPipelineHdr = this.createPostPipeline(this.resolveShaderCode('smaa', SMAA_SHADER), 'rgba16float');
    this.presentPipelineHdr = this.createPostPipeline(this.resolveShaderCode('present', PRESENT_TEXTURE_SHADER), 'rgba16float');
    this.upscalePipeline = this.createPostPipeline(this.resolveShaderCode('upscale', UPSCALE_SHADER), this.format);
    this.stageMap.set('pre-scene', []);
    this.stageMap.set('pre-post', []);
    this.stageMap.set('pre-composite', []);
    this.shadowMapFrameGroupMesh = this.device.createBindGroup({
      layout: this.shadowMapPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.shadowMapUniformBuffer } }],
    });
    this.shadowMapFrameGroupInstanced = this.device.createBindGroup({
      layout: this.shadowMapInstancedPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.shadowMapUniformBuffer } }],
    });
    this.shadowMapFrameGroupInstancedExternal = this.device.createBindGroup({
      layout: this.shadowMapInstancedExternalPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.shadowMapUniformBuffer } }],
    });
    this.shadowMapFrameGroupInstancedRigged = this.device.createBindGroup({
      layout: this.shadowMapInstancedRiggedPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.shadowMapUniformBuffer } }],
    });
    this.shadowMapFrameGroupInstancedRiggedExternal = this.device.createBindGroup({
      layout: this.shadowMapInstancedRiggedExternalPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.shadowMapUniformBuffer } }],
    });
    for (const stage of options?.stages ?? []) {
      this.registerStage(stage);
    }
  }

  registerStage(stage: WebGpuStage): void {
    const registrationIndex = this.stageRegistrationCounter;
    this.stageRegistrationCounter += 1;
    const registeredStage: RegisteredWebGpuStage = {
      ...stage,
      registrationIndex,
    };
    const stageList = this.stageMap.get(stage.injectionPoint);
    if (!stageList) {
      throw new Error(`Unknown stage injection point '${stage.injectionPoint}'.`);
    }
    if (stageList.some((existingStage) => existingStage.name === stage.name)) {
      console.warn(
        `WebGpuPostGraph stage '${stage.name}' is already registered at injection point '${stage.injectionPoint}'.`,
      );
    }
    stageList.push(registeredStage);
    stageList.sort((left, right) => {
      const leftOrder = left.order ?? 0;
      const rightOrder = right.order ?? 0;
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
      return left.registrationIndex - right.registrationIndex;
    });
  }

  private isTextureHandle(value: unknown): value is TextureHandle {
    if (!value || typeof value !== 'object') {
      return false;
    }
    const candidate = value as Partial<TextureHandle>;
    return !!candidate.texture && !!candidate.view && typeof candidate.format === 'string';
  }

  private detectStageResourceKind(value: unknown): WebGpuStageResourceKind | 'unknown' {
    if (value instanceof GPUBuffer) {
      return 'buffer';
    }
    if (this.isTextureHandle(value)) {
      return 'texture-handle';
    }
    if (value instanceof GPUTextureView) {
      return 'texture-view';
    }
    if (value instanceof GPUSampler) {
      return 'sampler';
    }
    if (typeof value === 'number') {
      return 'number';
    }
    if (typeof value === 'boolean') {
      return 'boolean';
    }
    if (typeof value === 'string') {
      return 'string';
    }
    if (value && typeof value === 'object') {
      return 'object';
    }
    return 'unknown';
  }

  private validateStageResourceContracts(
    stage: WebGpuStage,
    contracts: WebGpuStageResourceContract[] | undefined,
    phase: 'reads' | 'writes',
    stageResources: FrameResourceStore,
  ): void {
    for (const contract of contracts ?? []) {
      const required = contract.required ?? true;
      const hasResource = stageResources.has(contract.name);
      if (!hasResource) {
        if (required) {
          throw new Error(
            `Stage '${stage.name}' ${phase} contract missing required resource '${contract.name}'.`,
          );
        }
        continue;
      }
      if (!contract.kind) {
        continue;
      }
      const resourceValue = stageResources.get(contract.name);
      const detectedKind = this.detectStageResourceKind(resourceValue);
      if (detectedKind !== contract.kind) {
        throw new Error(
          `Stage '${stage.name}' ${phase} contract type mismatch for resource '${contract.name}': expected '${contract.kind}', got '${detectedKind}'.`,
        );
      }
    }
  }

  setScene(scene: RenderScene): void {
    this.sceneTextureLibrary = scene.textureLibrary ?? {};
    this.sceneTextureArrayLibrary = scene.textureArrayLibrary ?? {};
    this.dynamicTextureSources = scene.dynamicTextures ?? {};
    this.pruneStaleDynamicTextures();
    this.sceneDirectionalLightingEnabled = scene.directionalLightingEnabled !== false;
    this.sceneDirectionalLightingIntensity = this.sceneDirectionalLightingEnabled
      ? Math.max(0, scene.directionalLightingIntensity ?? 1)
      : 0;
    this.sceneKeyLightDirection = scene.keyLightDirection
      ? [scene.keyLightDirection[0], scene.keyLightDirection[1], scene.keyLightDirection[2]]
      : null;
    this.sceneKeyLightSourceSize = Number.isFinite(scene.keyLightSourceSize)
      ? Math.max(0, Math.min(1, scene.keyLightSourceSize ?? 1))
      : 1;
    this.sceneShadowMapBiasOverride = Number.isFinite(scene.shadowMapBiasOverride)
      ? Math.max(0, scene.shadowMapBiasOverride ?? 0)
      : null;
    this.sceneShadowMapSoftnessOverride = Number.isFinite(scene.shadowMapSoftnessOverride)
      ? Math.max(0, scene.shadowMapSoftnessOverride ?? 0)
      : null;
    this.sceneReflectionProbes = (scene.reflectionProbes ?? []).map((probe) => ({
      position: [probe.position[0], probe.position[1], probe.position[2]],
      radius: probe.radius,
      strength: probe.strength,
      tint: probe.tint,
    }));
    this.scenePlanarReflections = (scene.planarReflections ?? []).map((plane) => ({
      normal: [plane.normal[0], plane.normal[1], plane.normal[2]],
      offset: plane.offset,
      fadeStart: plane.fadeStart,
      fadeEnd: plane.fadeEnd,
      strength: plane.strength,
    }));
    this.applyEnvironmentMap(scene.environmentMap);
    const activeMeshes = new Set<SceneMeshInstance>();
    const nextGpuMeshes: GpuMesh[] = [];
    for (const mesh of scene.meshes) {
      let gpuMesh = this.gpuMeshCache.get(mesh);
      if (!gpuMesh) {
        gpuMesh = this.uploadMesh(mesh);
        this.gpuMeshCache.set(mesh, gpuMesh);
      }
      this.updateGpuMeshUniforms(mesh, gpuMesh);
      nextGpuMeshes.push(gpuMesh);
      activeMeshes.add(mesh);
    }
    for (const [mesh, gpuMesh] of this.gpuMeshCache.entries()) {
      if (activeMeshes.has(mesh)) {
        continue;
      }
      this.destroyGpuMesh(gpuMesh);
      this.gpuMeshCache.delete(mesh);
    }
    this.gpuMeshes = nextGpuMeshes;

    const activeInstancedMeshes = new Set<SceneInstancedMesh>();
    const nextGpuInstancedMeshes: GpuInstancedMesh[] = [];
    for (const mesh of scene.instancedMeshes ?? []) {
      let gpuMesh = this.gpuInstancedMeshCache.get(mesh);
      if (!gpuMesh) {
        gpuMesh = this.uploadInstancedMesh(mesh);
        this.gpuInstancedMeshCache.set(mesh, gpuMesh);
      }
      this.updateGpuInstancedMeshUniforms(mesh, gpuMesh);
      nextGpuInstancedMeshes.push(gpuMesh);
      activeInstancedMeshes.add(mesh);
    }
    for (const [mesh, gpuMesh] of this.gpuInstancedMeshCache.entries()) {
      if (activeInstancedMeshes.has(mesh)) {
        continue;
      }
      this.destroyGpuInstancedMesh(gpuMesh);
      this.gpuInstancedMeshCache.delete(mesh);
    }
    this.gpuInstancedMeshes = nextGpuInstancedMeshes;

    this.scenePointLights = scene.lights
      .filter((light) => light.type === 'point' || light.type === 'spot' || light.type === 'area')
      .slice(0, MAX_DYNAMIC_POINT_LIGHTS)
      .map((light) => ({
        type: light.type,
        position: [light.position[0], light.position[1], light.position[2]],
        color: [light.color[0], light.color[1], light.color[2]],
        intensity: light.intensity,
        range: light.range,
        castsShadows: light.castsShadows,
        direction: light.type === 'spot' || light.type === 'area'
          ? [light.direction[0], light.direction[1], light.direction[2]]
          : [0, -1, 0],
        spotInnerConeCos: light.type === 'spot' ? light.innerConeCos : 1,
        spotOuterConeCos: light.type === 'spot' ? light.outerConeCos : -1,
        areaSize: light.type === 'area' ? [light.size[0], light.size[1]] : [0, 0],
      }));
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, width); const h = Math.max(1, height);
    if (this.width === w && this.height === h) { return; }
    this.width = w; this.height = h;
    this.reallocateRenderTargets();
  }

  /**
   * Recompute render-scale dimensions from the current canvas size +
   * `this.renderScale` and re-create every intermediate render target at
   * the new dimensions. Idempotent; bails out implicitly when called
   * with the same dims (allocTexture re-creates regardless, but the
   * cost is a no-op when the new size matches the existing texture).
   * The swapchain itself stays at canvas size; only the internal HDR/AA
   * targets shrink or grow with the render scale.
   */
  private reallocateRenderTargets(): void {
    const rw = Math.max(1, Math.floor(this.width * this.renderScale));
    const rh = Math.max(1, Math.floor(this.height * this.renderScale));
    this.renderWidth = rw; this.renderHeight = rh;
    const bloomW = Math.max(1, Math.floor(rw / 4));
    const bloomH = Math.max(1, Math.floor(rh / 4));
    for (const name of ['scene-hdr', 'scene-normal', 'scene-material', 'scene-emissive', 'ao', 'bloom-prefilter', 'bloom-temp', 'bloom', 'dof-prefilter', 'dof-temp', 'dof', 'motion-blur', 'light-shafts', 'light-shafts-temp', 'emissive-accum-a', 'emissive-accum-b', 'composite-color', 'aa-output'] as const) {
      const fmt = name === 'ao' ? 'r8unorm' : 'rgba16float';
      // Bloom buffers run at quarter resolution to give the separable Gaussian
      // a much wider effective kernel without paying for huge per-tap radii.
      const isBloom = name === 'bloom-prefilter' || name === 'bloom-temp' || name === 'bloom';
      if (isBloom) {
        this.allocTexture(name, fmt, bloomW, bloomH);
      } else {
        this.allocTexture(name, fmt, rw, rh);
      }
    }
    this.allocTexture('scene-depth', 'depth24plus', rw, rh);
    this.emissiveAccumReadIsA = true;
    this.emissiveAccumInitialized = false;
    this.rebuildBindGroups();
  }

  /**
   * React to a `performance.renderScale` change. No-op when the scale is
   * unchanged. When it changes, the internal targets are reallocated at
   * the new render dimensions and bind groups are rebuilt; the upscale
   * pass becomes (a) inactive when the new scale is exactly 1 or (b)
   * active otherwise.
   */
  applyRenderScale(scale: number): void {
    const clamped = Math.max(0.1, Math.min(4, Number.isFinite(scale) ? scale : 1));
    if (this.renderScale === clamped) { return; }
    this.renderScale = clamped;
    if (this.width === 0 || this.height === 0) { return; }
    this.reallocateRenderTargets();
  }

  dispose(): void {
    // Destroy all cached mesh GPU resources.
    for (const [, gpuMesh] of this.gpuMeshCache) {
      this.destroyGpuMesh(gpuMesh);
    }
    this.gpuMeshCache.clear();
    this.gpuMeshes = [];

    for (const [, gpuMesh] of this.gpuInstancedMeshCache) {
      this.destroyGpuInstancedMesh(gpuMesh);
    }
    this.gpuInstancedMeshCache.clear();
    this.gpuInstancedMeshes = [];

    // Destroy render target textures stored in the resource store.
    for (const name of [
      'scene-hdr', 'scene-normal', 'scene-material', 'scene-emissive',
      'ao', 'bloom-prefilter', 'bloom-temp', 'bloom',
      'dof-prefilter', 'dof-temp', 'dof',
      'motion-blur', 'light-shafts', 'light-shafts-temp',
      'emissive-accum-a', 'emissive-accum-b',
      'composite-color', 'aa-output', 'scene-depth',
    ]) {
      const handle = this.resources.get<TextureHandle>(name);
      if (handle) {
        handle.texture.destroy();
      }
    }
    this.resources.clear();
    this.stageResources.clear();

    // Destroy shadow map textures.
    if (this.shadowMapTexture !== this.shadowMapFallbackTexture) {
      this.shadowMapTexture.texture.destroy();
    }
    this.shadowMapFallbackTexture.texture.destroy();

    // Destroy default/fallback textures.
    this.whiteTexture.texture.destroy();
    this.flatNormalTexture.texture.destroy();
    this.ormDefaultTexture.texture.destroy();

    // Destroy cached loaded textures.
    for (const [, pending] of this.textureCache) {
      void pending.then((loaded) => { loaded.texture.destroy(); });
    }
    this.textureCache.clear();

    for (const [, pending] of this.textureArrayCache) {
      void pending.then((loaded) => { loaded.texture.destroy(); });
    }
    this.textureArrayCache.clear();

    // Destroy dynamic textures.
    for (const [, entry] of this.dynamicTextures) {
      entry.texture.destroy();
    }
    this.dynamicTextures.clear();
    this.dynamicTextureSources = {};

    // Destroy GPU buffers.
    this.postUniformBuffer.destroy();
    this.upscaleUniformBuffer.destroy();
    this.sceneUniformBuffer.destroy();
    this.shadowCasterBuffer.destroy();
    this.pointLightBuffer.destroy();
    this.clusterUniformBuffer.destroy();
    this.clusterRecordBuffer.destroy();
    this.clusterLightIndexBuffer.destroy();
    this.shadowMapUniformBuffer.destroy();
    this.rigPaletteFallbackBuffer.destroy();

    // Null out bind group references.
    this.skyBindGroup = null;
    this.aoBindGroup = null;
    this.bloomPrefilterBindGroup = null;
    this.bloomBlurHorizontalBindGroup = null;
    this.bloomBlurHorizontalIterBindGroup = null;
    this.bloomBlurVerticalBindGroup = null;
    this.dofPrefilterBindGroup = null;
    this.dofBlurHorizontalBindGroup = null;
    this.dofBlurVerticalCombineBindGroup = null;
    this.motionBlurBindGroup = null;
    this.lightShaftsBindGroup = null;
    this.lightShaftsBlurHorizontalBindGroup = null;
    this.lightShaftsBlurVerticalBindGroup = null;
    this.compositeBindGroup = null;
    this.fxaaBindGroup = null;
    this.smaaBindGroup = null;
    this.presentBindGroup = null;
    this.fxaaBindGroupHdr = null;
    this.smaaBindGroupHdr = null;
    this.presentBindGroupHdr = null;
    this.upscaleBindGroup = null;
    this.disposed = true;
  }

  render(
    config: RendererConfig,
    timeSeconds: number,
    deltaTimeMs: number,
    frameIndex: number,
  ): RenderPassTimingResult[] {
    const timings: RenderPassTimingResult[] = [];
    // Apply the live render-scale before any per-frame uniform write so
    // that downstream `this.renderWidth` / `this.renderHeight` reflect
    // the requested resolution. Gated by the LOD master switch: when
    // disabled, force 1.0 regardless of the stored value, mirroring the
    // sampler-aniso gating pattern. No-op when the value is unchanged.
    const effectiveScale = config.performance.lod.enabled ? config.performance.lod.renderScale : 1;
    this.applyRenderScale(effectiveScale);
    this.syncGpuSceneState();

    // Upload dirty canvas dynamic textures (before any view renders).
    for (const [id, source] of Object.entries(this.dynamicTextureSources)) {
      if (source.kind === 'canvas') this.uploadCanvasDynamicTexture(id);
    }

    // Render RTT dynamic textures (each submits its own encoder so that
    // camera writeBuffer calls are sequenced before their draw commands).
    //
    // Safety notes:
    //  - Self-reference (a material sampling its own RTT): safe. The RTT
    //    output texture is written by the blit pass at the END of renderView
    //    (sampled only from shared transient G-buffer targets, never from itself),
    //    so there is no same-pass read-write hazard. The sampled content is
    //    always the previous frame's result until this renderView completes.
    //  - Ordering: RTTs render in registry insertion order. An RTT that samples
    //    an earlier RTT sees this frame's result; one sampling a later RTT sees
    //    last frame's. No dependency sorting in v1.
    //  - Size/disabled guards: ensureDynamicTexture clamps width/height >= 1;
    //    enabled === false skips the call entirely.
    for (const [id, source] of Object.entries(this.dynamicTextureSources)) {
      if (source.kind !== 'renderTarget') continue;
      if (source.enabled === false) continue;
      const entry = this.ensureDynamicTexture(id);
      if (!entry) continue;
      this.renderView(
        source.camera, entry.view, entry.width, entry.height,
        config, timeSeconds, deltaTimeMs, frameIndex, false, timings,
      );
    }

    // Main view.
    const swapchainView = this.context.getCurrentTexture().createView();
    this.renderView(
      this.camera, swapchainView, this.width, this.height,
      config, timeSeconds, deltaTimeMs, frameIndex, true, timings,
    );

    return timings;
  }

  /**
   * Render one full view (scene G-buffer → post stack → composite → AA →
   * present/blit) into `finalColorView` using `activeCamera`.
   *
   * Creates and submits its own GPUCommandEncoder so that the camera uniform
   * writeBuffer calls are sequenced correctly before this view's draw commands.
   *
   * @param isMainView When true, temporal state (motion-blur deltas, emissive
   *   accumulation ping-pong) is updated. False for RTT views so they do not
   *   corrupt the main view's inter-frame state.
   */
  private renderView(
    activeCamera: Camera,
    finalColorView: GPUTextureView,
    outputWidth: number,
    outputHeight: number,
    config: RendererConfig,
    timeSeconds: number,
    deltaTimeMs: number,
    frameIndex: number,
    isMainView: boolean,
    timings: RenderPassTimingResult[],
  ): void {
    const cp = activeCamera.getDisplayLocation(); const cf = activeCamera.displayForwardDir();
    const cr = activeCamera.displayRightDir(); const cu = activeCamera.displayUpDir();
    const frustumCullingEnabled = config.visibility.frustumCullingEnabled;
    const frustumPadding = Math.max(1, config.visibility.frustumCullingPadding);
    const tanHalfFovY = Math.tan(activeCamera.getDisplayFovYRadians() * 0.5);
    // Use the view's own output aspect for frustum culling so RTTs with a
    // different aspect ratio than the main canvas cull correctly.
    const viewAspect = Math.max(0.0001, outputWidth / Math.max(1, outputHeight));
    const tanHalfFovX = tanHalfFovY * viewAspect;
    const cameraNear = activeCamera.getNear();
    const cameraFar = activeCamera.getFar();
    const reflections = config.reflections;
    const reflectionModeIndex = reflections.mode === 'none' ? 0 : 1;

    const activeReflectionProbes = (reflections.probe.enabled ? this.sceneReflectionProbes : [])
      .slice(0, Math.max(0, Math.min(MAX_REFLECTION_PROBES, Math.round(reflections.probe.maxProbeCount))));
    const activePlanarReflections = (reflections.planar.enabled ? this.scenePlanarReflections : [])
      .slice(0, Math.max(0, Math.min(MAX_PLANAR_REFLECTIONS, Math.round(reflections.planar.maxPlanarCount))));
    const reflectionProbePayload = this.postDataScratch;
    const PROBE_PAYLOAD_OFFSET = 104;
    reflectionProbePayload.fill(0, PROBE_PAYLOAD_OFFSET, PROBE_PAYLOAD_OFFSET + MAX_REFLECTION_PROBES * 8);
    for (let index = 0; index < activeReflectionProbes.length; index += 1) {
      const probe = activeReflectionProbes[index];
      const base = PROBE_PAYLOAD_OFFSET + index * 4;
      reflectionProbePayload[base + 0] = probe.position[0];
      reflectionProbePayload[base + 1] = probe.position[1];
      reflectionProbePayload[base + 2] = probe.position[2];
      reflectionProbePayload[base + 3] = Math.max(0.001, probe.radius);
      const tint = probe.tint ?? [1, 1, 1];
      const tintBase = PROBE_PAYLOAD_OFFSET + MAX_REFLECTION_PROBES * 4 + index * 4;
      reflectionProbePayload[tintBase + 0] = Math.max(0, tint[0]);
      reflectionProbePayload[tintBase + 1] = Math.max(0, tint[1]);
      reflectionProbePayload[tintBase + 2] = Math.max(0, tint[2]);
      reflectionProbePayload[tintBase + 3] = Math.max(0, probe.strength ?? 1);
    }
    const PLANAR_PAYLOAD_OFFSET = PROBE_PAYLOAD_OFFSET + MAX_REFLECTION_PROBES * 8;
    this.postDataScratch.fill(0, PLANAR_PAYLOAD_OFFSET, PLANAR_PAYLOAD_OFFSET + MAX_PLANAR_REFLECTIONS * 8);
    for (let index = 0; index < activePlanarReflections.length; index += 1) {
      const plane = activePlanarReflections[index];
      const base = PLANAR_PAYLOAD_OFFSET + index * 4;
      this.postDataScratch[base + 0] = plane.normal[0];
      this.postDataScratch[base + 1] = plane.normal[1];
      this.postDataScratch[base + 2] = plane.normal[2];
      this.postDataScratch[base + 3] = plane.offset;
      const paramsBase = PLANAR_PAYLOAD_OFFSET + MAX_PLANAR_REFLECTIONS * 4 + index * 4;
      this.postDataScratch[paramsBase + 0] = plane.fadeStart ?? 0;
      this.postDataScratch[paramsBase + 1] = plane.fadeEnd ?? 0;
      this.postDataScratch[paramsBase + 2] = Math.max(0, plane.strength ?? 1);
      this.postDataScratch[paramsBase + 3] = 0;
    }

    const previousCamera = this.previousCameraPosition ?? cp;
    const previousForward = this.previousCameraForward ?? cf;
    const deltaPosition: [number, number, number] = isMainView
      ? [cp[0] - previousCamera[0], cp[1] - previousCamera[1], cp[2] - previousCamera[2]]
      : [0, 0, 0];
    if (isMainView) {
      this.previousCameraPosition = cp;
      this.previousCameraForward = cf;
    }

    const deltaForward: [number, number, number] = isMainView
      ? [cf[0] - previousForward[0], cf[1] - previousForward[1], cf[2] - previousForward[2]]
      : [0, 0, 0];

    const positionDeltaRight =
      deltaPosition[0] * cr[0] + deltaPosition[1] * cr[1] + deltaPosition[2] * cr[2];
    const positionDeltaUp =
      deltaPosition[0] * cu[0] + deltaPosition[1] * cu[1] + deltaPosition[2] * cu[2];
    const motionDeltaForward =
      deltaPosition[0] * cf[0] + deltaPosition[1] * cf[1] + deltaPosition[2] * cf[2];
    const angularDeltaRight =
      deltaForward[0] * cr[0] + deltaForward[1] * cr[1] + deltaForward[2] * cr[2];
    const angularDeltaUp =
      deltaForward[0] * cu[0] + deltaForward[1] * cu[1] + deltaForward[2] * cu[2];

    const motionDeltaRight = positionDeltaRight + angularDeltaRight * 3.2;
    const motionDeltaUp = positionDeltaUp + angularDeltaUp * 3.2;
    const motionShutterScale = Math.min(2, Math.max(0, config.motionBlur.shutterAngle / 360));

    const debugViewIndex = (() => {
      switch (config.clustered.debugView) {
        case 'bloom':
          return 1;
        case 'clusters':
          return 2;
        case 'deferred-lighting':
          return 3;
        case 'emissive':
          return 4;
        case 'emissive-trails':
          return 5;
        case 'gbuffer-depth':
          return 6;
        case 'gbuffer-normals':
          return 7;
        case 'light-shafts':
          return 8;
        case 'lights':
          return 9;
        case 'metallic':
          return 10;
        case 'reflection':
          return 11;
        case 'roughness':
          return 12;
        case 'shadows':
          return 13;
        case 'ssao':
          return 14;
        default:
          return 0;
      }
    })();

    const env = config.environment;
    const sanitizeScalar = (value: number, fallback: number, min: number, max: number): number => {
      if (!Number.isFinite(value)) {
        return fallback;
      }
      return Math.max(min, Math.min(max, value));
    };
    const sanitizeColor = (
      candidate: [number, number, number],
      fallback: [number, number, number],
    ): [number, number, number] => {
      return [
        sanitizeScalar(candidate[0], fallback[0], 0, 1),
        sanitizeScalar(candidate[1], fallback[1], 0, 1),
        sanitizeScalar(candidate[2], fallback[2], 0, 1),
      ];
    };

    const skyEnabled = env.skyEnabled;
    const environmentHorizonBlendStart = sanitizeScalar(env.horizonBlendStart, -0.14, -1, 1);
    const environmentHorizonBlendEnd = sanitizeScalar(env.horizonBlendEnd, 0.09, -1, 1);
    const environmentHorizonFogInfluence = skyEnabled
      ? sanitizeScalar(env.horizonFogInfluence, 0.18, 0, 1)
      : -1;
    const environmentGroundLift = skyEnabled ? sanitizeScalar(env.groundLift, 0.012, 0, 0.5) : 0;
    const environmentSkyColorAbove = skyEnabled
      ? sanitizeColor(env.skyColorAboveHorizon, [0.12, 0.18, 0.28])
      : ([0, 0, 0] as [number, number, number]);
    const environmentSkyColorBelow = skyEnabled
      ? sanitizeColor(env.skyColorBelowHorizon, [0.03, 0.05, 0.09])
      : ([0, 0, 0] as [number, number, number]);
    const environmentHorizonFogColor = skyEnabled
      ? sanitizeColor(env.horizonFogColor, [0.08, 0.12, 0.14])
      : ([0, 0, 0] as [number, number, number]);

    const keyLight = (() => {
      const azimuthRadians = (config.globalIllumination.keyLightAzimuthDeg * Math.PI) / 180;
      const elevationRadians = (config.globalIllumination.keyLightElevationDeg * Math.PI) / 180;
      const horizontal = Math.cos(elevationRadians);
      return [
        Math.cos(azimuthRadians) * horizontal,
        Math.sin(elevationRadians),
        Math.sin(azimuthRadians) * horizontal,
      ] as const;
    })();
    const sceneKeyLight = this.sceneKeyLightDirection ?? keyLight;
    const keyLightEnabled = config.globalIllumination.keyLightEnabled && this.sceneDirectionalLightingEnabled;
    const directionalLightingIntensity = keyLightEnabled
      ? this.sceneDirectionalLightingIntensity * Math.max(0, config.globalIllumination.keyLightIntensity)
      : 0;
    const keyLightColor: [number, number, number] = [
      sanitizeScalar(config.globalIllumination.keyLightColor[0], 1.0, 0, 1),
      sanitizeScalar(config.globalIllumination.keyLightColor[1], 0.98, 0, 1),
      sanitizeScalar(config.globalIllumination.keyLightColor[2], 0.95, 0, 1),
    ];
    const keyLightSourceVisible = config.globalIllumination.keyLightSourceVisible ? 1 : 0;
    const keyLightSourceEmissive = config.globalIllumination.keyLightSourceEmissive ? 1 : 0;
    const keyLightSourceSize = sanitizeScalar(
      this.sceneKeyLightSourceSize * config.globalIllumination.keyLightSourceRadius,
      1,
      0.01,
      1,
    );
    const keyLightSourceEdgeSoftness = sanitizeScalar(
      config.globalIllumination.keyLightSourceEdgeSoftness,
      0.6,
      0,
      1,
    );
    const fillLightStrength = Math.max(0, config.globalIllumination.fillLightStrength);
    const ambientStrength = Math.max(0, config.globalIllumination.ambientStrength);
    const environmentSpecularStrength = skyEnabled
      ? Math.max(0, config.globalIllumination.environmentSpecularStrength)
      : 0;
    const shadowMinVisibility = Math.max(0, Math.min(1, config.globalIllumination.shadowMinVisibility));

    const shafts = config.emissiveEffects.lightShafts;
    const shaftsEnabled = config.emissiveEffects.enabled && shafts.enabled ? 1 : 0;
    const shaftsIntensity = sanitizeScalar(shafts.intensity, 0.8, 0, 8);
    const shaftsDecay = sanitizeScalar(shafts.decay, 1.1, 0, 8);
    const shaftsSamples = sanitizeScalar(shafts.sampleCount, 48, 1, 128);
    const shaftsThreshold = sanitizeScalar(shafts.threshold, 1.0, 0, 16);
    const emissiveEffectsEnabled = config.emissiveEffects.enabled;
    const emissiveEffectsTrailLength = sanitizeScalar(config.emissiveEffects.trailLength, 0.82, 0, 0.9995);
    const emissiveEffectsBlur = sanitizeScalar(config.emissiveEffects.blur, 1.2, 0, 4);
    const emissiveEffectsBoost = sanitizeScalar(config.emissiveEffects.boost, 1, 0, 30);
    const emissiveEffectsHistoryReady = emissiveEffectsEnabled && this.emissiveAccumInitialized ? 1 : 0;
    const reflectionEdgeFadeStart = sanitizeScalar(config.reflections.edgeFadeStart, 0.05, 0, 0.999);
    const reflectionEdgeFadeEnd = sanitizeScalar(
      config.reflections.edgeFadeEnd,
      0.2,
      reflectionEdgeFadeStart + 0.001,
      1.0,
    );

    const pd = this.postDataScratch;
    pd[0] = timeSeconds; pd[1] = this.renderWidth; pd[2] = this.renderHeight; pd[3] = config.bloom.intensity;
    pd[4] = config.bloom.threshold; pd[5] = config.bloom.knee; pd[6] = config.depthOfField.focusDistance; pd[7] = config.depthOfField.focusRange;
    pd[8] = config.depthOfField.aperture; pd[9] = config.depthOfField.maxCoC; pd[10] = tonemapperToIndex(config.colorGrading.tonemapper); pd[11] = config.colorGrading.exposure;
    pd[12] = config.colorGrading.contrast; pd[13] = config.colorGrading.saturation; pd[14] = config.colorGrading.temperature; pd[15] = config.colorGrading.tint;
    pd[16] = config.ambientOcclusion.enabled ? 1 : 0;
    pd[17] = Math.max(0, config.ambientOcclusion.intensity);
    pd[18] = Math.max(0.01, config.ambientOcclusion.radius);
    pd[19] = 0;
    pd[20] = config.bloom.enabled ? 1 : 0; pd[21] = config.depthOfField.enabled ? 1 : 0; pd[22] = 0; pd[23] = debugViewIndex;
    pd[24] = config.motionBlur.enabled ? 1 : 0; pd[25] = config.motionBlur.intensity; pd[26] = motionShutterScale; pd[27] = config.motionBlur.sampleCount;
    pd[28] = motionDeltaRight; pd[29] = motionDeltaUp; pd[30] = motionDeltaForward; pd[31] = 0;
    pd[32] = Math.max(1, config.clustered.tileSizeX); pd[33] = Math.max(1, config.clustered.tileSizeY); pd[34] = config.shadows.enabled ? 1 : 0; pd[35] = config.colorGrading.enabled ? 1 : 0;
    pd[36] = 0; pd[37] = 0; pd[38] = 0; pd[39] = 0;
    pd[40] = 0; pd[41] = 0; pd[42] = 0; pd[43] = reflectionModeIndex;
    pd[44] = activeReflectionProbes.length; pd[45] = activePlanarReflections.length; pd[46] = Math.max(0, reflections.probe.strength); pd[47] = Math.max(0, reflections.planar.strength);
    pd[48] = reflectionEdgeFadeStart; pd[49] = reflectionEdgeFadeEnd; pd[50] = this.environmentMapEnabled ? 1 : 0; pd[51] = this.environmentMapIntensity;
    pd[52] = cf[0]; pd[53] = cf[1]; pd[54] = cf[2]; pd[55] = 0;
    pd[56] = cr[0]; pd[57] = cr[1]; pd[58] = cr[2]; pd[59] = 0;
    pd[60] = cu[0]; pd[61] = cu[1]; pd[62] = cu[2]; pd[63] = 0;
    pd[64] = cp[0]; pd[65] = cp[1]; pd[66] = cp[2]; pd[67] = 0;
    pd[68] = activeCamera.getDisplayFovYRadians(); pd[69] = activeCamera.getNear(); pd[70] = activeCamera.getFar(); pd[71] = environmentHorizonBlendStart;
    pd[72] = environmentHorizonBlendEnd; pd[73] = environmentHorizonFogInfluence; pd[74] = environmentGroundLift; pd[75] = 0;
    pd[76] = environmentSkyColorAbove[0]; pd[77] = environmentSkyColorAbove[1]; pd[78] = environmentSkyColorAbove[2]; pd[79] = 0;
    pd[80] = environmentSkyColorBelow[0]; pd[81] = environmentSkyColorBelow[1]; pd[82] = environmentSkyColorBelow[2]; pd[83] = 0;
    pd[84] = environmentHorizonFogColor[0]; pd[85] = environmentHorizonFogColor[1]; pd[86] = environmentHorizonFogColor[2]; pd[87] = 0;
    pd[88] = sceneKeyLight[0]; pd[89] = sceneKeyLight[1]; pd[90] = sceneKeyLight[2]; pd[91] = directionalLightingIntensity;
    pd[92] = shaftsEnabled; pd[93] = 0; pd[94] = shaftsIntensity; pd[95] = shaftsDecay;
    pd[96] = shaftsSamples; pd[97] = shaftsThreshold; pd[98] = emissiveEffectsHistoryReady; pd[99] = 0;
    pd[100] = emissiveEffectsEnabled ? 1 : 0; pd[101] = emissiveEffectsTrailLength; pd[102] = emissiveEffectsBlur; pd[103] = emissiveEffectsBoost;
    this.device.queue.writeBuffer(this.postUniformBuffer, 0, pd);

    const shadowMapTechniqueEnabled = config.shadows.directionalTechnique === 'shadow-map';
    this.ensureShadowMapResolution(config.shadows.directionalResolution);
    this.updateShadowMapUniformData(sceneKeyLight, config, shadowMapTechniqueEnabled, cp, cameraFar);

    const sd = this.sceneUniformScratch;
    sd[0] = timeSeconds; sd[1] = this.renderWidth; sd[2] = this.renderHeight; sd[3] = 0;
    sd[4] = cp[0]; sd[5] = cp[1]; sd[6] = cp[2]; sd[7] = 0;
    sd[8] = cf[0]; sd[9] = cf[1]; sd[10] = cf[2]; sd[11] = 0;
    sd[12] = cr[0]; sd[13] = cr[1]; sd[14] = cr[2]; sd[15] = 0;
    sd[16] = cu[0]; sd[17] = cu[1]; sd[18] = cu[2]; sd[19] = 0;
    sd[20] = activeCamera.getDisplayFovYRadians(); sd[21] = activeCamera.getNear(); sd[22] = activeCamera.getFar(); sd[23] = config.shadows.enabled ? 1 : 0;
    sd[24] = config.fog.enabled ? 1 : 0; sd[25] = config.fog.density; sd[26] = config.fog.startDistance; sd[27] = config.fog.endDistance;
    sd[28] = config.fog.color[0]; sd[29] = config.fog.color[1]; sd[30] = config.fog.color[2]; sd[31] = config.fog.heightFalloff;
    sd[32] = sceneKeyLight[0]; sd[33] = sceneKeyLight[1]; sd[34] = sceneKeyLight[2]; sd[35] = directionalLightingIntensity;
    sd[36] = keyLightColor[0]; sd[37] = keyLightColor[1]; sd[38] = keyLightColor[2]; sd[39] = keyLightSourceVisible;
    sd[40] = this.detectShadowReceiverHeight(); sd[41] = this.detectShadowReceiverBand();
    sd[42] = Math.max(0, Math.min(2.5, config.shadows.pointShadowStrength));
    sd[43] = Math.max(0.1, Math.min(0.95, config.shadows.pointShadowSoftness));
    sd[44] = Math.max(0.1, Math.min(0.95, config.shadows.spotShadowSoftness));
    sd[45] = Math.max(0.1, Math.min(0.95, config.shadows.areaShadowSoftness));
    sd[46] = environmentHorizonBlendStart; sd[47] = environmentHorizonBlendEnd;
    sd[48] = environmentHorizonFogInfluence; sd[49] = environmentGroundLift;
    sd[50] = keyLightSourceSize; sd[51] = keyLightSourceEmissive;
    sd[52] = environmentSkyColorAbove[0]; sd[53] = environmentSkyColorAbove[1]; sd[54] = environmentSkyColorAbove[2]; sd[55] = 0;
    sd[56] = environmentSkyColorBelow[0]; sd[57] = environmentSkyColorBelow[1]; sd[58] = environmentSkyColorBelow[2]; sd[59] = 0;
    sd[60] = environmentHorizonFogColor[0]; sd[61] = environmentHorizonFogColor[1]; sd[62] = environmentHorizonFogColor[2]; sd[63] = keyLightSourceEdgeSoftness;
    sd[64] = fillLightStrength; sd[65] = ambientStrength; sd[66] = environmentSpecularStrength; sd[67] = shadowMinVisibility;
    this.device.queue.writeBuffer(this.sceneUniformBuffer, 0, sd);

    const shadowCasterData = this.shadowCasterScratch;
    shadowCasterData.fill(0);
    let shadowCasterCount = 0;
    const shadowCastingPointLights = this.scenePointLights.filter((light) => light.castsShadows);
    for (const mesh of this.gpuMeshes) {
      if (mesh.transparent || !mesh.castsShadows) {
        continue;
      }
      if (shadowCasterCount >= MAX_SHADOW_CASTERS) {
        break;
      }
      const m = mesh.worldTransform;
      const cx = mesh.boundsCenter[0];
      const cy = mesh.boundsCenter[1];
      const cz = mesh.boundsCenter[2];
      const worldX = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
      const worldY = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
      const worldZ = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
      const scaleX = Math.hypot(m[0], m[1], m[2]);
      const scaleY = Math.hypot(m[4], m[5], m[6]);
      const scaleZ = Math.hypot(m[8], m[9], m[10]);
      const rawRadius = mesh.boundsRadius * Math.max(scaleX, scaleY, scaleZ);
      const radius = rawRadius;
      const isLikelyReceiverSurface =
        scaleY < Math.max(0.06, scaleX * 0.12) &&
        scaleY < Math.max(0.06, scaleZ * 0.12);
      if (isLikelyReceiverSurface) {
        continue;
      }
      if (radius < 0.08 || radius > 6) {
        continue;
      }
      const base = shadowCasterCount * 4;
      shadowCasterData[base] = worldX;
      shadowCasterData[base + 1] = worldY;
      shadowCasterData[base + 2] = worldZ;
      shadowCasterData[base + 3] = radius;
      shadowCasterCount += 1;
    }
    for (const [inst, mesh] of this.gpuInstancedMeshCache.entries()) {
      if (shadowCasterCount >= MAX_SHADOW_CASTERS) {
        break;
      }
      if (!mesh.castsShadows || mesh.drawSourceMode !== 'cpuPacked') {
        continue;
      }
      const localCenter = mesh.localBoundsCenter;
      const localRadius = mesh.localBoundsRadius;
      for (const transform of inst.instanceTransforms) {
        if (shadowCasterCount >= MAX_SHADOW_CASTERS) {
          break;
        }

        const worldX =
          transform[0] * localCenter[0] +
          transform[4] * localCenter[1] +
          transform[8] * localCenter[2] +
          transform[12];
        const worldY =
          transform[1] * localCenter[0] +
          transform[5] * localCenter[1] +
          transform[9] * localCenter[2] +
          transform[13];
        const worldZ =
          transform[2] * localCenter[0] +
          transform[6] * localCenter[1] +
          transform[10] * localCenter[2] +
          transform[14];
        const scaleX = Math.hypot(transform[0], transform[1], transform[2]);
        const scaleY = Math.hypot(transform[4], transform[5], transform[6]);
        const scaleZ = Math.hypot(transform[8], transform[9], transform[10]);
        const rawRadius = localRadius * Math.max(scaleX, scaleY, scaleZ);
        const radius = rawRadius;
        if (radius < 0.08 || radius > 6) {
          continue;
        }

        // Keep only casters that can plausibly occlude at least one shadow-casting point light.
        if (shadowCastingPointLights.length > 0) {
          let potentiallyRelevant = false;
          for (const light of shadowCastingPointLights) {
            const dx = worldX - light.position[0];
            const dy = worldY - light.position[1];
            const dz = worldZ - light.position[2];
            const maxDistance = light.range + radius + 0.4;
            if (dx * dx + dy * dy + dz * dz <= maxDistance * maxDistance) {
              potentiallyRelevant = true;
              break;
            }
          }
          if (!potentiallyRelevant) {
            continue;
          }
        }

        const base = shadowCasterCount * 4;
        shadowCasterData[base] = worldX;
        shadowCasterData[base + 1] = worldY;
        shadowCasterData[base + 2] = worldZ;
        shadowCasterData[base + 3] = radius;
        shadowCasterCount += 1;
      }
    }
    this.device.queue.writeBuffer(this.shadowCasterBuffer, 0, shadowCasterData);

    const clusteredLightingData = this.buildClusteredLightingData(config, activeCamera);

    const pointLightData = this.pointLightScratch;
    pointLightData.fill(0);
    if (clusteredLightingData.valid) {
      pointLightData[0] = this.scenePointLights.length;
    } else {
      pointLightData[0] = 0;
    }
    for (let lightIndex = 0; lightIndex < this.scenePointLights.length; lightIndex += 1) {
      if (!clusteredLightingData.valid) {
        break;
      }
      const light = this.scenePointLights[lightIndex];
      const base = 4 + lightIndex * 16;
      const softness = light.type === 'spot'
        ? config.shadows.spotShadowSoftness
        : light.type === 'area'
          ? config.shadows.areaShadowSoftness
          : config.shadows.pointShadowSoftness;
      const shadowStrength = light.type === 'spot'
        ? config.shadows.spotShadowStrength
        : light.type === 'area'
          ? config.shadows.areaShadowStrength
          : config.shadows.pointShadowStrength;
      const typeCode = light.type === 'spot' ? 1 : light.type === 'area' ? 2 : 0;
      const typeTechnique = light.type === 'spot'
        ? config.shadows.spotTechnique
        : light.type === 'area'
          ? config.shadows.areaTechnique
          : config.shadows.pointTechnique;
      const encodedType = typeCode + (typeTechnique === 'shadow-map' ? 10 : 0);
      const directionLength = Math.hypot(light.direction[0], light.direction[1], light.direction[2]);
      const normalizedDirection: [number, number, number] = directionLength > 0.000001
        ? [
          light.direction[0] / directionLength,
          light.direction[1] / directionLength,
          light.direction[2] / directionLength,
        ]
        : [0, -1, 0];
      const spotInner = Math.max(-1, Math.min(1, light.spotInnerConeCos));
      const spotOuter = Math.max(-1, Math.min(spotInner, light.spotOuterConeCos));
      const areaSizeAverage = (Math.max(0, light.areaSize[0]) + Math.max(0, light.areaSize[1])) * 0.5;
      const areaAspect = Math.max(0, light.areaSize[0]) / Math.max(0.0001, Math.max(0, light.areaSize[1]));
      pointLightData[base + 0] = light.position[0];
      pointLightData[base + 1] = light.position[1];
      pointLightData[base + 2] = light.position[2];
      const packedRange = Math.max(0.001, light.range);
      pointLightData[base + 3] = light.castsShadows ? packedRange : -packedRange;
      pointLightData[base + 4] = light.color[0];
      pointLightData[base + 5] = light.color[1];
      pointLightData[base + 6] = light.color[2];
      pointLightData[base + 7] = Math.max(0, light.intensity);
      pointLightData[base + 8] = Math.max(0.1, Math.min(0.95, softness));
      pointLightData[base + 9] = encodedType;
      pointLightData[base + 10] = light.type === 'spot' ? spotInner : areaSizeAverage;
      pointLightData[base + 11] = light.type === 'spot' ? spotOuter : areaAspect;
      pointLightData[base + 12] = normalizedDirection[0];
      pointLightData[base + 13] = normalizedDirection[1];
      pointLightData[base + 14] = normalizedDirection[2];
      pointLightData[base + 15] = Math.max(0, Math.min(2.5, shadowStrength));
    }
    this.device.queue.writeBuffer(this.pointLightBuffer, 0, pointLightData);
    this.device.queue.writeBuffer(
      this.clusterUniformBuffer,
      0,
      clusteredLightingData.uniformData.buffer,
      clusteredLightingData.uniformData.byteOffset,
      clusteredLightingData.uniformData.byteLength,
    );
    this.ensureClusterStorageCapacity(
      clusteredLightingData.clusterRecords.length,
      clusteredLightingData.clusterLightIndices.length,
    );
    this.device.queue.writeBuffer(
      this.clusterRecordBuffer,
      0,
      clusteredLightingData.clusterRecords.buffer,
      clusteredLightingData.clusterRecords.byteOffset,
      clusteredLightingData.clusterRecords.byteLength,
    );
    this.device.queue.writeBuffer(
      this.clusterLightIndexBuffer,
      0,
      clusteredLightingData.clusterLightIndices.buffer,
      clusteredLightingData.clusterLightIndices.byteOffset,
      clusteredLightingData.clusterLightIndices.byteLength,
    );

    this.stageResources.clear();
    this.stageResources.set('frame-index', frameIndex);
    this.stageResources.set('frame-time-seconds', timeSeconds);
    this.stageResources.set('frame-delta-ms', deltaTimeMs);
    this.stageResources.set('viewport-width', this.renderWidth);
    this.stageResources.set('viewport-height', this.renderHeight);

    const hdr = this.req('scene-hdr'); const norm = this.req('scene-normal'); const mat = this.req('scene-material'); const emissive = this.req('scene-emissive');
    const depth = this.req('scene-depth'); const ao = this.req('ao'); const bloomPrefilter = this.req('bloom-prefilter');
    const bloomTemp = this.req('bloom-temp'); const bloom = this.req('bloom');
    const dofPrefilter = this.req('dof-prefilter'); const dofTemp = this.req('dof-temp');
    const dof = this.req('dof'); const motionBlur = this.req('motion-blur'); const lightShafts = this.req('light-shafts');
    const lightShaftsTemp = this.req('light-shafts-temp');
    const emissiveAccumA = this.req('emissive-accum-a');
    const emissiveAccumB = this.req('emissive-accum-b');
    const compositeColor = this.req('composite-color');
    this.stageResources.set('scene-hdr', hdr);
    this.stageResources.set('scene-normal', norm);
    this.stageResources.set('scene-material', mat);
    this.stageResources.set('scene-emissive', emissive);
    this.stageResources.set('scene-depth', depth);
    this.stageResources.set('ao', ao);
    this.stageResources.set('bloom-prefilter', bloomPrefilter);
    this.stageResources.set('bloom-temp', bloomTemp);
    this.stageResources.set('bloom', bloom);
    this.stageResources.set('dof-prefilter', dofPrefilter);
    this.stageResources.set('dof-temp', dofTemp);
    this.stageResources.set('dof', dof);
    this.stageResources.set('motion-blur', motionBlur);
    this.stageResources.set('light-shafts', lightShafts);
    this.stageResources.set('light-shafts-temp', lightShaftsTemp);
    this.stageResources.set('emissive-accum-a', emissiveAccumA);
    this.stageResources.set('emissive-accum-b', emissiveAccumB);
    this.stageResources.set('composite-color', compositeColor);
    // Expose the renderer's per-frame camera/sky/light uniform buffer to
    // user-injected `webGpuStages`. The struct shape is `FrameUniforms` as
    // documented in `SCENE_UNIFORMS_WGSL` above (68 floats); stage authors
    // must declare a matching `struct FrameUniforms { ... }` in their WGSL
    // and bind this buffer as `var<uniform>` to compute clip-space positions
    // (camera basis + fov + near/far + viewport) and sample the procedural
    // sky / sun (sky*Color, keyLightDir, keyLightColor, fog*).
    this.stageResources.set('scene-frame-uniforms', this.sceneUniformBuffer);
    const canvas = finalColorView;
    this.stageResources.set('canvas-view', canvas);
    const enc = this.device.createCommandEncoder();

    this.executeStages(
      'pre-scene',
      timings,
      {
        device: this.device,
        encoder: enc,
        config,
        frameIndex,
        timeSeconds,
        deltaTimeMs,
        width: this.renderWidth,
        height: this.renderHeight,
        resources: this.stageResources,
      },
    );

    this.tp(timings, 'shadow-map', () => {
      if (!config.shadows.enabled || !shadowMapTechniqueEnabled) {
        return;
      }
      this.renderShadowMap(enc);
    });

    this.tp(timings, 'scene-prepass', () => {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: hdr.view,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: {r:0,g:0,b:0,a:1},
          },
          {
            view: norm.view,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: {r:.5,g:.5,b:1,a:1},
          },
          {
            view: mat.view,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: {r:0,g:1,b:0,a:1},
          },
          {
            view: emissive.view,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: {r:0,g:0,b:0,a:1},
          },
        ],
        depthStencilAttachment: {
          view: depth.view,
          depthClearValue:1,
          depthLoadOp:'clear',
          depthStoreOp:'store',
        },
      });

      if (this.skyBindGroup) {
        pass.setPipeline(this.skyPipeline);
        pass.setBindGroup(0, this.skyBindGroup);
        pass.draw(3);
      }
      // Draws a batch of instanced meshes (already filtered to a single
      // transparency bucket by the caller). Extracted so opaque and
      // transparent instanced meshes can be interleaved with the regular
      // (non-instanced) opaque/transparent passes below: all opaque geometry
      // (regular *and* instanced) must be drawn before any transparent
      // geometry, otherwise a later opaque instanced draw (e.g. terrain) can
      // paint over an already-drawn transparent `alwaysOnTop` mesh (e.g. an
      // in-world HUD) despite its depth-test bypass, since that bypass only
      // affects how the HUD's own fragments are tested/written — it doesn't
      // stop subsequent opaque draws from overwriting the color buffer.
      const drawInstancedMeshBatch = (meshes: GpuInstancedMesh[]): void => {
        if (meshes.length === 0) {
          return;
        }
        if (this.instancedFrameGroupVersion !== this.clusterBufferVersion) {
          this.instancedFrameGroupCache.clear();
          this.instancedFrameGroupVersion = this.clusterBufferVersion;
        }
        const frameGroupCache = this.instancedFrameGroupCache;
        let currentInstancedPipeline: GPURenderPipeline | null = null;
        for (const m of meshes) {
          if (m.instanceCount <= 0) {
            continue;
          }
          if (frustumCullingEnabled && m.worldBoundsRadius > 0) {
            const visible = this.isSphereVisibleInFrustum(
              m.worldBoundsCenter,
              m.worldBoundsRadius * frustumPadding,
              cp,
              cf,
              cr,
              cu,
              tanHalfFovX,
              tanHalfFovY,
              cameraNear,
              cameraFar,
            );
            if (!visible) {
              continue;
            }
          }
          let activeInstancedPipeline = m.transparent
            ? this.getSceneInstancedTransparentPipeline(m.transparentBlendMode, m.alwaysOnTop)
            : this.sceneInstancedPipeline;
          if (m.drawSourceMode === 'gpuExternal') {
            if (!m.externalPipelineSignature) {
              console.warn('Skipping gpuExternal instanced draw with missing pipeline signature.');
              continue;
            }
            const externalCache =
              m.drawProfile === 'rigged'
                ? this.externalRiggedInstancedPipelineCache
                : this.externalInstancedPipelineCache;
            const externalPipeline = externalCache.get(
              m.externalPipelineSignature,
            );
            if (!externalPipeline) {
              console.warn('Skipping gpuExternal instanced draw with missing pipeline.');
              continue;
            }
            activeInstancedPipeline = externalPipeline;
          } else if (m.drawProfile === 'rigged') {
            activeInstancedPipeline = m.transparent
              ? this.getSceneInstancedRiggedTransparentPipeline(m.transparentBlendMode)
              : this.sceneInstancedRiggedPipeline;
          }
          if (currentInstancedPipeline !== activeInstancedPipeline) {
            pass.setPipeline(activeInstancedPipeline);
            currentInstancedPipeline = activeInstancedPipeline;
          }
          let frameGroup = frameGroupCache.get(activeInstancedPipeline);
          if (!frameGroup) {
            frameGroup = this.device.createBindGroup({
              layout: activeInstancedPipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
                { binding: 1, resource: { buffer: this.shadowCasterBuffer } },
                { binding: 2, resource: { buffer: this.pointLightBuffer } },
                { binding: 3, resource: { buffer: this.clusterUniformBuffer } },
                { binding: 4, resource: { buffer: this.clusterRecordBuffer } },
                { binding: 5, resource: { buffer: this.clusterLightIndexBuffer } },
                { binding: 6, resource: { buffer: this.shadowMapUniformBuffer } },
                { binding: 7, resource: this.shadowMapTexture.view },
              ],
            });
            frameGroupCache.set(activeInstancedPipeline, frameGroup);
          }
          pass.setBindGroup(0, frameGroup);
          const meshGroup = m.drawProfile === 'rigged'
            ? (
                activeInstancedPipeline === this.sceneInstancedRiggedPipeline && m.riggedMeshBindGroup
                  ? m.riggedMeshBindGroup
                  : this.createInstancedMeshBindGroup(
                      activeInstancedPipeline,
                      m.materialBuffer,
                      m.instancedMaterialTableBuffer,
                      m.baseColorView,
                      m.normalView,
                      m.ormView,
                      m.aoView,
                      m.rmView,
                      m.roughnessView,
                      m.metallicView,
                      m.anisotropyView,
                      m.emissiveView,
                      m.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
                    )
              )
            : (
                activeInstancedPipeline === this.sceneInstancedPipeline
                  ? m.meshBindGroup
                  : this.createInstancedMeshBindGroup(
                      activeInstancedPipeline,
                      m.materialBuffer,
                      m.instancedMaterialTableBuffer,
                      m.baseColorView,
                      m.normalView,
                      m.ormView,
                      m.aoView,
                      m.rmView,
                      m.roughnessView,
                      m.metallicView,
                      m.anisotropyView,
                      m.emissiveView,
                    )
              );
          if (!meshGroup) {
            continue;
          }
          pass.setBindGroup(1, meshGroup);
          pass.setVertexBuffer(0, m.vertexBuffer);
          let instanceBufferStartSlot = 1;
          if (m.drawProfile === 'rigged') {
            if (!m.skinJointBuffer || !m.skinWeightBuffer) {
              continue;
            }
            pass.setVertexBuffer(1, m.skinJointBuffer);
            pass.setVertexBuffer(2, m.skinWeightBuffer);
            instanceBufferStartSlot = 3;
          }
          if (m.drawSourceMode === 'gpuExternal') {
            let bufferSlot = instanceBufferStartSlot;
            for (const externalBinding of m.externalInstanceBuffers) {
              pass.setVertexBuffer(bufferSlot, externalBinding.buffer, externalBinding.offset ?? 0);
              bufferSlot += 1;
            }
          } else {
            pass.setVertexBuffer(instanceBufferStartSlot, m.instanceBuffer);
          }
          pass.setIndexBuffer(m.indexBuffer, 'uint32');
          pass.drawIndexed(m.indexCount, m.instanceCount);
        }
      };

      // Opaque instanced meshes (e.g. terrain) must land in the depth/color
      // buffers before any transparent draw below, regular or instanced.
      drawInstancedMeshBatch(this.gpuInstancedMeshes.filter((m) => !m.transparent));

      if (this.gpuMeshes.length > 0) {
        if (this.sceneFrameGroupVersion !== this.clusterBufferVersion) {
          const sceneEntries: GPUBindGroupEntry[] = [
            { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
            { binding: 1, resource: { buffer: this.shadowCasterBuffer } },
            { binding: 2, resource: { buffer: this.pointLightBuffer } },
            { binding: 3, resource: { buffer: this.clusterUniformBuffer } },
            { binding: 4, resource: { buffer: this.clusterRecordBuffer } },
            { binding: 5, resource: { buffer: this.clusterLightIndexBuffer } },
            { binding: 6, resource: { buffer: this.shadowMapUniformBuffer } },
            { binding: 7, resource: this.shadowMapTexture.view },
          ];
          this.sceneFrameGroupOpaque = this.device.createBindGroup({
            layout: this.scenePipeline.getBindGroupLayout(0),
            entries: sceneEntries,
          });
          this.sceneFrameGroupTransparent = this.device.createBindGroup({
            layout: this.sceneTransparentPipeline.getBindGroupLayout(0),
            entries: sceneEntries,
          });
          this.sceneFrameGroupTransparentEntries = sceneEntries;
          this.sceneFrameGroupTransparentExtras.clear();
          this.sceneFrameGroupVersion = this.clusterBufferVersion;
        }
        const frameGroupOpaque = this.sceneFrameGroupOpaque!;
        const visibleOpaqueMeshes: GpuMesh[] = [];
        const visibleTransparentMeshes: GpuMesh[] = [];
        for (const m of this.gpuMeshes) {
          if (frustumCullingEnabled) {
            const worldCenter = this.computeWorldBoundsCenter(m.worldTransform, m.boundsCenter);
            const scaleX = Math.hypot(m.worldTransform[0], m.worldTransform[1], m.worldTransform[2]);
            const scaleY = Math.hypot(m.worldTransform[4], m.worldTransform[5], m.worldTransform[6]);
            const scaleZ = Math.hypot(m.worldTransform[8], m.worldTransform[9], m.worldTransform[10]);
            const worldRadius = m.boundsRadius * Math.max(scaleX, scaleY, scaleZ);
            const visible = this.isSphereVisibleInFrustum(
              worldCenter,
              worldRadius * frustumPadding,
              cp,
              cf,
              cr,
              cu,
              tanHalfFovX,
              tanHalfFovY,
              cameraNear,
              cameraFar,
            );
            if (!visible) {
              continue;
            }
          }
          if (m.transparent) {
            visibleTransparentMeshes.push(m);
          } else {
            visibleOpaqueMeshes.push(m);
          }
        }

        pass.setPipeline(this.scenePipeline);
        pass.setBindGroup(0, frameGroupOpaque);
        for (const m of visibleOpaqueMeshes) {
          pass.setBindGroup(1, m.meshBindGroup);
          pass.setVertexBuffer(0, m.vertexBuffer);
          pass.setIndexBuffer(m.indexBuffer, 'uint32');
          pass.drawIndexed(m.indexCount);
        }

        visibleTransparentMeshes.sort((left, right) => {
          const leftCenter = this.computeWorldBoundsCenter(left.worldTransform, left.boundsCenter);
          const rightCenter = this.computeWorldBoundsCenter(right.worldTransform, right.boundsCenter);
          const leftDistanceSq =
            (leftCenter[0] - cp[0]) * (leftCenter[0] - cp[0]) +
            (leftCenter[1] - cp[1]) * (leftCenter[1] - cp[1]) +
            (leftCenter[2] - cp[2]) * (leftCenter[2] - cp[2]);
          const rightDistanceSq =
            (rightCenter[0] - cp[0]) * (rightCenter[0] - cp[0]) +
            (rightCenter[1] - cp[1]) * (rightCenter[1] - cp[1]) +
            (rightCenter[2] - cp[2]) * (rightCenter[2] - cp[2]);
          return rightDistanceSq - leftDistanceSq;
        });

        if (visibleTransparentMeshes.length > 0) {
          let currentTransparentPipeline: GPURenderPipeline | null = null;
          for (const m of visibleTransparentMeshes) {
            const transparentPipeline = this.getSceneTransparentPipeline(m.transparentBlendMode, m.alwaysOnTop);
            if (currentTransparentPipeline !== transparentPipeline) {
              pass.setPipeline(transparentPipeline);
              pass.setBindGroup(0, this.getSceneFrameGroupForTransparent(transparentPipeline));
              currentTransparentPipeline = transparentPipeline;
            }
            pass.setBindGroup(1, this.getTransparentMeshBindGroup(m, transparentPipeline));
            pass.setVertexBuffer(0, m.vertexBuffer);
            pass.setIndexBuffer(m.indexBuffer, 'uint32');
            pass.drawIndexed(m.indexCount);
          }
        }
      }

      // Transparent instanced meshes are drawn last, after every opaque draw
      // (regular and instanced) and the regular transparent pass above.
      drawInstancedMeshBatch(this.gpuInstancedMeshes.filter((m) => m.transparent));
      pass.end();
    });

    this.executeStages(
      'pre-post',
      timings,
      {
        device: this.device,
        encoder: enc,
        config,
        frameIndex,
        timeSeconds,
        deltaTimeMs,
        width: this.renderWidth,
        height: this.renderHeight,
        resources: this.stageResources,
      },
    );

    this.tp(timings, 'ambient-occlusion', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:ao.view, loadOp:'clear', storeOp:'store', clearValue:{r:1,g:1,b:1,a:1}}] });
      if (this.aoBindGroup) { pass.setPipeline(this.aoPipeline); pass.setBindGroup(0, this.aoBindGroup); pass.draw(3); }
      pass.end();
    });
    this.tp(timings, 'bloom-prefilter', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:bloomPrefilter.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.bloomPrefilterBindGroup) {
        pass.setPipeline(this.bloomPrefilterPipeline);
        pass.setBindGroup(0, this.bloomPrefilterBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'bloom-blur-horizontal', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:bloomTemp.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.bloomBlurHorizontalBindGroup) {
        pass.setPipeline(this.bloomBlurHorizontalPipeline);
        pass.setBindGroup(0, this.bloomBlurHorizontalBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'bloom-blur-vertical', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:bloom.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.bloomBlurVerticalBindGroup) {
        pass.setPipeline(this.bloomBlurVerticalPipeline);
        pass.setBindGroup(0, this.bloomBlurVerticalBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    // Iterate the H/V Gaussian several more times. Each pass uses a small
    // radius (so no discrete-tap "bokeh" ghosting), but applying it many
    // times widens the effective kernel into a smooth, painterly bloom.
    // Total H/V passes = `config.bloom.mipCount` (the initial pair already
    // ran above, so we run `mipCount - 1` additional iterations).
    const totalBloomIterations = Math.max(1, Math.min(10, Math.floor(config.bloom.mipCount)));
    const extraBloomIterations = Math.max(0, totalBloomIterations - 1);
    for (let i = 0; i < extraBloomIterations; i = i + 1) {
      this.tp(timings, 'bloom-blur-horizontal-iter', () => {
        const pass = enc.beginRenderPass({ colorAttachments: [{view:bloomTemp.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
        if (this.bloomBlurHorizontalIterBindGroup) {
          pass.setPipeline(this.bloomBlurHorizontalPipeline);
          pass.setBindGroup(0, this.bloomBlurHorizontalIterBindGroup);
          pass.draw(3);
        }
        pass.end();
      });
      this.tp(timings, 'bloom-blur-vertical-iter', () => {
        const pass = enc.beginRenderPass({ colorAttachments: [{view:bloom.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
        if (this.bloomBlurVerticalBindGroup) {
          pass.setPipeline(this.bloomBlurVerticalPipeline);
          pass.setBindGroup(0, this.bloomBlurVerticalBindGroup);
          pass.draw(3);
        }
        pass.end();
      });
    }
    this.tp(timings, 'depth-of-field-prefilter', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:dofPrefilter.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:0}}] });
      if (this.dofPrefilterBindGroup) {
        pass.setPipeline(this.dofPrefilterPipeline);
        pass.setBindGroup(0, this.dofPrefilterBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'depth-of-field-blur-horizontal', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:dofTemp.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:0}}] });
      if (this.dofBlurHorizontalBindGroup) {
        pass.setPipeline(this.dofBlurHorizontalPipeline);
        pass.setBindGroup(0, this.dofBlurHorizontalBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'depth-of-field-blur-vertical', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:dof.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.dofBlurVerticalCombineBindGroup) {
        pass.setPipeline(this.dofBlurVerticalCombinePipeline);
        pass.setBindGroup(0, this.dofBlurVerticalCombineBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'motion-blur', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:motionBlur.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.motionBlurBindGroup) { pass.setPipeline(this.motionBlurPipeline); pass.setBindGroup(0, this.motionBlurBindGroup); pass.draw(3); }
      pass.end();
    });
    this.tp(timings, 'light-shafts', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:lightShafts.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.lightShaftsBindGroup) {
        pass.setPipeline(this.lightShaftsPipeline);
        pass.setBindGroup(0, this.lightShaftsBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'light-shafts-blur-horizontal', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:lightShaftsTemp.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.lightShaftsBlurHorizontalBindGroup) {
        pass.setPipeline(this.lightShaftsBlurHorizontalPipeline);
        pass.setBindGroup(0, this.lightShaftsBlurHorizontalBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    this.tp(timings, 'light-shafts-blur-vertical', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:lightShafts.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.lightShaftsBlurVerticalBindGroup) {
        pass.setPipeline(this.lightShaftsBlurVerticalPipeline);
        pass.setBindGroup(0, this.lightShaftsBlurVerticalBindGroup);
        pass.draw(3);
      }
      pass.end();
    });
    const emissiveHistoryRead = this.emissiveAccumReadIsA ? emissiveAccumA : emissiveAccumB;
    const emissiveAccumWrite = this.emissiveAccumReadIsA ? emissiveAccumB : emissiveAccumA;
    this.tp(timings, 'emissive-effects-accumulation', () => {
      const pass = enc.beginRenderPass({
        colorAttachments: [{
          view: emissiveAccumWrite.view,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        }],
      });
      const bindGroup = this.device.createBindGroup({
        layout: this.emissiveEffectsAccumulationPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.postUniformBuffer } },
          { binding: 1, resource: this.linearSampler },
          { binding: 2, resource: emissive.view },
          { binding: 3, resource: emissiveHistoryRead.view },
        ],
      });
      pass.setPipeline(this.emissiveEffectsAccumulationPipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    });
    this.emissiveAccumReadIsA = isMainView ? !this.emissiveAccumReadIsA : this.emissiveAccumReadIsA;
    this.emissiveAccumInitialized = isMainView ? emissiveEffectsEnabled : this.emissiveAccumInitialized;
    const activeEmissiveAccum = emissiveAccumWrite;
    this.stageResources.set('emissive-effects', activeEmissiveAccum);
    this.compositeBindGroup = this.device.createBindGroup({
      layout: this.compositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: mat.view },
        { binding: 3, resource: ao.view },
        { binding: 4, resource: bloom.view },
        { binding: 5, resource: dof.view },
        { binding: 6, resource: motionBlur.view },
        { binding: 7, resource: norm.view },
        { binding: 8, resource: lightShafts.view },
        { binding: 9, resource: emissive.view },
        { binding: 10, resource: activeEmissiveAccum.view },
        { binding: 11, resource: hdr.view },
        { binding: 12, resource: this.environmentMapView ?? this.whiteTexture.view },
        { binding: 13, resource: this.environmentSampler! },
      ],
    });
    this.fxaaBindGroup = this.device.createBindGroup({
      layout: this.fxaaPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: compositeColor.view },
      ],
    });
    this.smaaBindGroup = this.device.createBindGroup({
      layout: this.smaaPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: compositeColor.view },
      ],
    });
    this.presentBindGroup = this.device.createBindGroup({
      layout: this.presentPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: compositeColor.view },
      ],
    });
    this.fxaaBindGroupHdr = this.device.createBindGroup({
      layout: this.fxaaPipelineHdr.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: compositeColor.view },
      ],
    });
    this.smaaBindGroupHdr = this.device.createBindGroup({
      layout: this.smaaPipelineHdr.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: compositeColor.view },
      ],
    });
    this.presentBindGroupHdr = this.device.createBindGroup({
      layout: this.presentPipelineHdr.getBindGroupLayout(0),
      entries: [
        { binding: 1, resource: this.linearSampler },
        { binding: 2, resource: compositeColor.view },
      ],
    });

    this.executeStages(
      'pre-composite',
      timings,
      {
        device: this.device,
        encoder: enc,
        config,
        frameIndex,
        timeSeconds,
        deltaTimeMs,
        width: this.renderWidth,
        height: this.renderHeight,
        resources: this.stageResources,
      },
    );

    this.tp(timings, 'color-grading', () => {
      const pass = enc.beginRenderPass({ colorAttachments: [{view:compositeColor.view, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
      if (this.compositeBindGroup) { pass.setPipeline(this.compositePipeline); pass.setBindGroup(0, this.compositeBindGroup); pass.draw(3); }
      pass.end();
    });

    // When the internal render scale matches the canvas (renderScale === 1)
    // the AA / present pass writes directly to the swapchain just as it
    // historically did. When they differ, AA writes to the render-scale
    // `aa-output` intermediate so the upscale pass can reconstruct edges
    // and CAS-sharpen on its way to the swapchain. AA mode `none` skips
    // its own pass entirely while upscaling -- the upscale shader can
    // sample `composite-color` directly with no perceptual difference
    // from a passthrough copy.
    const aaOutput = this.req('aa-output');
    const upscaleNeeded = this.renderWidth !== outputWidth || this.renderHeight !== outputHeight;
    const aaMode = config.antiAliasing.mode;
    const skipAaPass = upscaleNeeded && aaMode === 'none';
    const aaTargetView = upscaleNeeded ? aaOutput.view : canvas;

    if (!skipAaPass) {
      const smaaPipe = upscaleNeeded ? this.smaaPipelineHdr : this.smaaPipeline;
      const fxaaPipe = upscaleNeeded ? this.fxaaPipelineHdr : this.fxaaPipeline;
      const presentPipe = upscaleNeeded ? this.presentPipelineHdr : this.presentPipeline;
      const smaaBg = upscaleNeeded ? this.smaaBindGroupHdr : this.smaaBindGroup;
      const fxaaBg = upscaleNeeded ? this.fxaaBindGroupHdr : this.fxaaBindGroup;
      const presentBg = upscaleNeeded ? this.presentBindGroupHdr : this.presentBindGroup;
      this.tp(timings, aaMode === 'smaa' ? 'webgpu-smaa' : aaMode === 'fxaa' ? 'webgpu-fxaa' : 'webgpu-present', () => {
        const pass = enc.beginRenderPass({ colorAttachments: [{view:aaTargetView, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
        if (aaMode === 'smaa' && smaaBg) {
          pass.setPipeline(smaaPipe);
          pass.setBindGroup(0, smaaBg);
          pass.draw(3);
        } else if (aaMode === 'fxaa' && fxaaBg) {
          pass.setPipeline(fxaaPipe);
          pass.setBindGroup(0, fxaaBg);
          pass.draw(3);
        } else if (presentBg) {
          pass.setPipeline(presentPipe);
          pass.setBindGroup(0, presentBg);
          pass.draw(3);
        }
        pass.end();
      });
    }

    if (upscaleNeeded) {
      const upscaleSourceView = aaMode === 'none' ? compositeColor.view : aaOutput.view;
      const upscaleData = new Float32Array([this.renderWidth, this.renderHeight, 0, 0]);
      this.device.queue.writeBuffer(this.upscaleUniformBuffer, 0, upscaleData);
      this.upscaleBindGroup = this.device.createBindGroup({
        layout: this.upscalePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.upscaleUniformBuffer } },
          { binding: 1, resource: this.linearSampler },
          { binding: 2, resource: upscaleSourceView },
        ],
      });
      this.tp(timings, 'webgpu-upscale', () => {
        const pass = enc.beginRenderPass({ colorAttachments: [{view:canvas, loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}] });
        if (this.upscaleBindGroup) {
          pass.setPipeline(this.upscalePipeline);
          pass.setBindGroup(0, this.upscaleBindGroup);
          pass.draw(3);
        }
        pass.end();
      });
    }

    this.device.queue.submit([enc.finish()]);
  }

  private syncGpuSceneState(): void {
    for (const [mesh, gpuMesh] of this.gpuMeshCache.entries()) {
      this.updateGpuMeshUniforms(mesh, gpuMesh);
    }
    for (const [instancedMesh, gpuMesh] of this.gpuInstancedMeshCache.entries()) {
      this.updateGpuInstancedMeshUniforms(instancedMesh, gpuMesh);
    }
  }

  private ensureShadowMapResolution(resolution: number): void {
    const clampedResolution = Math.max(128, Math.floor(resolution));
    if (this.shadowMapResolution === clampedResolution && this.shadowMapTexture !== this.shadowMapFallbackTexture) {
      return;
    }
    if (this.shadowMapTexture !== this.shadowMapFallbackTexture) {
      this.shadowMapTexture.texture.destroy();
    }
    this.shadowMapResolution = clampedResolution;
    this.shadowMapTexture = this.createDepthTexture(this.shadowMapResolution);
    this.clusterBufferVersion += 1;
  }

  private updateShadowMapUniformData(
    keyLightDirection: readonly [number, number, number],
    config: RendererConfig,
    shadowMapTechniqueEnabled: boolean,
    cameraPositionWorld: readonly [number, number, number],
    cameraFar: number,
  ): void {
    const normalize = (value: [number, number, number]): [number, number, number] => {
      const length = Math.hypot(value[0], value[1], value[2]);
      if (length <= 0.000001) {
        return [0, 1, 0];
      }
      return [value[0] / length, value[1] / length, value[2] / length];
    };
    const dot = (a: readonly number[], b: readonly number[]): number => {
      return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    };
    const cross = (a: readonly number[], b: readonly number[]): [number, number, number] => {
      return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
    };

    const lightForward = normalize([
      -keyLightDirection[0],
      -keyLightDirection[1],
      -keyLightDirection[2],
    ]);
    const provisionalUp: [number, number, number] = Math.abs(lightForward[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
    const lightRight = normalize(cross(provisionalUp, lightForward));
    const lightUp = normalize(cross(lightForward, lightRight));

    // Resolve the LOD shadow-distance cull radius. The multiplier is
    // interpreted as a fraction of the camera's far plane: casters whose
    // world-space distance from the camera exceeds this radius are
    // excluded from the directional shadow ortho box. With multiplier
    // >= 1 (or LOD disabled) no culling occurs and behavior matches the
    // pre-LOD baseline. We never shrink the orthographic Z range or
    // clamp XY around the casters' centroid -- both produced visible
    // smearing on mobile where distant casters fell outside the box and
    // received clamp-to-edge shadow texels.
    const lodActive = this.lodConfig.enabled && this.lodConfig.shadowDistanceMultiplier < 1;
    const cullRadius = lodActive
      ? cameraFar * this.lodConfig.shadowDistanceMultiplier
      : Number.POSITIVE_INFINITY;
    const cameraX = cameraPositionWorld[0];
    const cameraY = cameraPositionWorld[1];
    const cameraZ = cameraPositionWorld[2];

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const mesh of this.gpuMeshes) {
      if (mesh.transparent || !mesh.castsShadows) {
        continue;
      }
      const worldCenter = this.computeWorldBoundsCenter(mesh.worldTransform, mesh.boundsCenter);
      const scaleX = Math.hypot(mesh.worldTransform[0], mesh.worldTransform[1], mesh.worldTransform[2]);
      const scaleY = Math.hypot(mesh.worldTransform[4], mesh.worldTransform[5], mesh.worldTransform[6]);
      const scaleZ = Math.hypot(mesh.worldTransform[8], mesh.worldTransform[9], mesh.worldTransform[10]);
      const worldRadius = mesh.boundsRadius * Math.max(scaleX, scaleY, scaleZ);
      if (lodActive) {
        const dx = worldCenter[0] - cameraX;
        const dy = worldCenter[1] - cameraY;
        const dz = worldCenter[2] - cameraZ;
        const reach = cullRadius + worldRadius;
        if (dx * dx + dy * dy + dz * dz > reach * reach) {
          continue;
        }
      }
      const lx = dot(worldCenter, lightRight);
      const ly = dot(worldCenter, lightUp);
      const lz = dot(worldCenter, lightForward);
      minX = Math.min(minX, lx - worldRadius);
      maxX = Math.max(maxX, lx + worldRadius);
      minY = Math.min(minY, ly - worldRadius);
      maxY = Math.max(maxY, ly + worldRadius);
      minZ = Math.min(minZ, lz - worldRadius);
      maxZ = Math.max(maxZ, lz + worldRadius);
    }
    for (const mesh of this.gpuInstancedMeshes) {
      if (!mesh.castsShadows || mesh.instanceCount <= 0) {
        continue;
      }
      const worldCenter = mesh.worldBoundsCenter;
      const worldRadius = mesh.worldBoundsRadius;
      if (lodActive) {
        const dx = worldCenter[0] - cameraX;
        const dy = worldCenter[1] - cameraY;
        const dz = worldCenter[2] - cameraZ;
        const reach = cullRadius + worldRadius;
        if (dx * dx + dy * dy + dz * dz > reach * reach) {
          continue;
        }
      }
      const lx = dot(worldCenter, lightRight);
      const ly = dot(worldCenter, lightUp);
      const lz = dot(worldCenter, lightForward);
      minX = Math.min(minX, lx - worldRadius);
      maxX = Math.max(maxX, lx + worldRadius);
      minY = Math.min(minY, ly - worldRadius);
      maxY = Math.max(maxY, ly + worldRadius);
      minZ = Math.min(minZ, lz - worldRadius);
      maxZ = Math.max(maxZ, lz + worldRadius);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)) {
      minX = -10;
      maxX = 10;
      minY = -10;
      maxY = 10;
      minZ = -30;
      maxZ = 30;
    }

    const paddingXY = 0.75;
    const paddingZ = 1.5;
    minX -= paddingXY;
    maxX += paddingXY;
    minY -= paddingXY;
    maxY += paddingXY;
    minZ -= paddingZ;
    maxZ += paddingZ;

    const centerX = (minX + maxX) * 0.5;
    const centerY = (minY + maxY) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;
    const lightOrigin: [number, number, number] = [
      lightRight[0] * centerX + lightUp[0] * centerY + lightForward[0] * centerZ,
      lightRight[1] * centerX + lightUp[1] * centerY + lightForward[1] * centerZ,
      lightRight[2] * centerX + lightUp[2] * centerY + lightForward[2] * centerZ,
    ];

    const shadowMapBias = this.sceneShadowMapBiasOverride ?? config.shadows.shadowMapBias;
    const shadowMapSoftness = this.sceneShadowMapSoftnessOverride ?? config.shadows.shadowMapSoftness;
    // Map the ShadowFilter token to a kernel radius consumed by the WGSL
    // PCF loop: 'hard' -> 0 (1x1 single tap), 'pcf-3x3' -> 1 (3x3), 'pcf-5x5' -> 2 (5x5).
    const shadowFilterKernelRadius =
      config.shadows.filter === 'pcf-5x5' ? 2
      : config.shadows.filter === 'pcf-3x3' ? 1
      : 0;

    const uniform = new Float32Array([
      lightRight[0], lightRight[1], lightRight[2], minX,
      lightUp[0], lightUp[1], lightUp[2], minY,
      lightForward[0], lightForward[1], lightForward[2], minZ,
      lightOrigin[0], lightOrigin[1], lightOrigin[2], maxX,
      maxY, maxZ, shadowMapTechniqueEnabled ? 1 : 0, config.shadows.shadowMapStrength,
      shadowMapBias, shadowMapSoftness, this.shadowMapResolution, shadowFilterKernelRadius,
    ]);
    this.device.queue.writeBuffer(this.shadowMapUniformBuffer, 0, uniform);
  }

  private renderShadowMap(encoder: GPUCommandEncoder): void {
    const pass = encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowMapTexture.view,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    const frameGroupMesh = this.shadowMapFrameGroupMesh!;

    const frameGroupInstanced = this.shadowMapFrameGroupInstanced!;

    const frameGroupInstancedExternal = this.shadowMapFrameGroupInstancedExternal!;

    const frameGroupInstancedRigged = this.shadowMapFrameGroupInstancedRigged!;

    const frameGroupInstancedRiggedExternal = this.shadowMapFrameGroupInstancedRiggedExternal!;

    pass.setPipeline(this.shadowMapPipeline);
    pass.setBindGroup(0, frameGroupMesh);
    for (const mesh of this.gpuMeshes) {
      if (mesh.transparent || !mesh.castsShadows) {
        continue;
      }
      pass.setBindGroup(1, mesh.shadowBindGroup);
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      pass.drawIndexed(mesh.indexCount);
    }

    for (const mesh of this.gpuInstancedMeshes) {
      if (!mesh.castsShadows || mesh.instanceCount <= 0) {
        continue;
      }
      const riggedShadowGroup = mesh.rigEnabled
        ? this.device.createBindGroup({
            layout: this.shadowMapInstancedRiggedPipeline.getBindGroupLayout(1),
            entries: [{ binding: 0, resource: { buffer: mesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer } }],
          })
        : null;
      const riggedExternalShadowGroup = mesh.rigEnabled
        ? this.device.createBindGroup({
            layout: this.shadowMapInstancedRiggedExternalPipeline.getBindGroupLayout(1),
            entries: [{ binding: 0, resource: { buffer: mesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer } }],
          })
        : null;
      if (mesh.drawSourceMode === 'gpuExternal') {
        if (mesh.rigEnabled) {
          if (!mesh.skinJointBuffer || !mesh.skinWeightBuffer || !riggedExternalShadowGroup) {
            continue;
          }
          pass.setPipeline(this.shadowMapInstancedRiggedExternalPipeline);
          pass.setBindGroup(0, frameGroupInstancedRiggedExternal);
          pass.setBindGroup(1, riggedExternalShadowGroup);
          pass.setVertexBuffer(0, mesh.vertexBuffer);
          pass.setVertexBuffer(1, mesh.skinJointBuffer);
          pass.setVertexBuffer(2, mesh.skinWeightBuffer);
        } else {
          pass.setPipeline(this.shadowMapInstancedExternalPipeline);
          pass.setBindGroup(0, frameGroupInstancedExternal);
          pass.setVertexBuffer(0, mesh.vertexBuffer);
        }
        const matrixBinding = mesh.externalInstanceBuffers.find((binding) => {
          for (const attribute of binding.layout.attributes) {
            if (attribute.shaderLocation === 4) {
              return true;
            }
          }
          return false;
        });
        if (!matrixBinding) {
          continue;
        }
        const rigStateBinding = mesh.externalInstanceBuffers.find((binding) => {
          for (const attribute of binding.layout.attributes) {
            if (attribute.shaderLocation === 11) {
              return true;
            }
          }
          return false;
        });
        if (mesh.rigEnabled) {
          if (!rigStateBinding) {
            continue;
          }
          pass.setVertexBuffer(3, matrixBinding.buffer, matrixBinding.offset ?? 0);
          pass.setVertexBuffer(4, rigStateBinding.buffer, rigStateBinding.offset ?? 0);
        } else {
          pass.setVertexBuffer(1, matrixBinding.buffer, matrixBinding.offset ?? 0);
        }
      } else {
        if (mesh.rigEnabled) {
          if (!mesh.skinJointBuffer || !mesh.skinWeightBuffer || !riggedShadowGroup) {
            continue;
          }
          pass.setPipeline(this.shadowMapInstancedRiggedPipeline);
          pass.setBindGroup(0, frameGroupInstancedRigged);
          pass.setBindGroup(1, riggedShadowGroup);
          pass.setVertexBuffer(0, mesh.vertexBuffer);
          pass.setVertexBuffer(1, mesh.skinJointBuffer);
          pass.setVertexBuffer(2, mesh.skinWeightBuffer);
          pass.setVertexBuffer(3, mesh.instanceBuffer);
        } else {
          pass.setPipeline(this.shadowMapInstancedPipeline);
          pass.setBindGroup(0, frameGroupInstanced);
          pass.setVertexBuffer(0, mesh.vertexBuffer);
          pass.setVertexBuffer(1, mesh.instanceBuffer);
        }
      }
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      pass.drawIndexed(mesh.indexCount, mesh.instanceCount);
    }
    pass.end();
  }

  private uploadMesh(inst: SceneMeshInstance): GpuMesh {
    const { geometry, material, transform } = inst;
    const vb = this.device.createBuffer({ size: geometry.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(vb, 0, geometry.vertices.buffer, geometry.vertices.byteOffset, geometry.vertices.byteLength);
    const ib = this.device.createBuffer({ size: geometry.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(ib, 0, geometry.indices.buffer, geometry.indices.byteOffset, geometry.indices.byteLength);
    const matData = this.buildMaterialData(material);
    const mb = this.device.createBuffer({ size: MATERIAL_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(
      mb,
      0,
      matData.buffer,
      matData.byteOffset,
      matData.byteLength,
    );
    const world = transform ?? mat4Identity();
    const tb = this.device.createBuffer({ size: TRANSFORM_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(tb, 0, world.buffer, world.byteOffset, world.byteLength);

    const geometryBounds = this.computeGeometryBounds(geometry);

    const gpuMesh: GpuMesh = {
      vertexBuffer: vb,
      vertexBufferSize: geometry.vertices.byteLength,
      indexBuffer: ib,
      indexBufferSize: geometry.indices.byteLength,
      indexCount: geometry.indexCount,
      geometryVersion: geometry.version ?? 0,
      materialBuffer: mb,
      transformBuffer: tb,
      baseColorView: this.whiteTexture.view,
      normalView: this.flatNormalTexture.view,
      ormView: this.ormDefaultTexture.view,
      aoView: this.whiteTexture.view,
      rmView: this.whiteTexture.view,
      roughnessView: this.whiteTexture.view,
      metallicView: this.whiteTexture.view,
      anisotropyView: this.whiteTexture.view,
      emissiveView: this.whiteTexture.view,
      meshBindGroup: this.createMeshBindGroup(
        this.scenePipeline,
        mb,
        tb,
        this.whiteTexture.view,
        this.flatNormalTexture.view,
        this.ormDefaultTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
      ),
      transparentMeshBindGroup: this.createMeshBindGroup(
        this.sceneTransparentPipeline,
        mb,
        tb,
        this.whiteTexture.view,
        this.flatNormalTexture.view,
        this.ormDefaultTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
      ),
      transparentExtraMeshBindGroups: new Map<GPURenderPipeline, GPUBindGroup>(),
      worldTransform: new Float32Array(world),
      boundsCenter: geometryBounds.center,
      boundsExtents: geometryBounds.extents,
      boundsRadius: geometryBounds.radius,
      transparent: material.transparent,
      transparentBlendMode: resolveSceneBlendMode(material),
      alwaysOnTop: material.alwaysOnTop === true,
      castsShadows: material.castsShadows,
      receivesShadows: material.receivesShadows,
      shadowBindGroup: this.createShadowMeshBindGroup(tb),
    };

    const baseColorTextureUrl = this.resolveMaterialTextureUrl(material, 'baseColor');
    const normalTextureUrl = this.resolveMaterialTextureUrl(material, 'normal');
    const ormTextureUrl = this.resolveMaterialTextureUrl(material, 'orm');
    const aoTextureUrl = this.resolveMaterialTextureUrl(material, 'ao');
    const rmTextureUrl = this.resolveMaterialTextureUrl(material, 'rm');
    const roughnessTextureUrl = this.resolveMaterialTextureUrl(material, 'roughness');
    const metallicTextureUrl = this.resolveMaterialTextureUrl(material, 'metallic');
    const anisotropyTextureUrl = this.resolveMaterialTextureUrl(material, 'anisotropy');
    const emissiveTextureUrl = this.resolveMaterialTextureUrl(material, 'emissive');

    let baseColorView = this.whiteTexture.view;
    let normalView = this.flatNormalTexture.view;
    let ormView = this.ormDefaultTexture.view;
    let aoView = this.whiteTexture.view;
    let rmView = this.whiteTexture.view;
    let roughnessView = this.whiteTexture.view;
    let metallicView = this.whiteTexture.view;
    let anisotropyView = this.whiteTexture.view;
    let emissiveView = this.whiteTexture.view;
    // `allowUncached` is set for the synchronous initial application (dynamic
    // textures / defaults), where `inst` is not yet in `gpuMeshCache` because
    // the caller inserts it only after `uploadMesh` returns. Async URL-load
    // callbacks leave it false so they never touch an evicted/destroyed mesh.
    const applyBindGroup = (allowUncached = false): void => {
      if (this.disposed) { return; }
      if (!allowUncached && !this.gpuMeshCache.has(inst)) { return; }
      gpuMesh.baseColorView = baseColorView;
      gpuMesh.normalView = normalView;
      gpuMesh.ormView = ormView;
      gpuMesh.aoView = aoView;
      gpuMesh.rmView = rmView;
      gpuMesh.roughnessView = roughnessView;
      gpuMesh.metallicView = metallicView;
      gpuMesh.anisotropyView = anisotropyView;
      gpuMesh.emissiveView = emissiveView;
      gpuMesh.meshBindGroup = this.createMeshBindGroup(
        this.scenePipeline,
        mb,
        tb,
        baseColorView,
        normalView,
        ormView,
        aoView,
        rmView,
        roughnessView,
        metallicView,
        anisotropyView,
        emissiveView,
      );
      gpuMesh.transparentMeshBindGroup = this.createMeshBindGroup(
        this.sceneTransparentPipeline,
        mb,
        tb,
        baseColorView,
        normalView,
        ormView,
        aoView,
        rmView,
        roughnessView,
        metallicView,
        anisotropyView,
        emissiveView,
      );
      gpuMesh.transparentExtraMeshBindGroups.clear();
    };

    // Dynamic-texture slots: resolve synchronously and override defaults.
    // If a slot is backed by a dynamic texture, skip the URL load for that slot.
    let hasDynamic = false;
    const dynBase = this.resolveMaterialDynamicView(material, 'baseColor');
    if (dynBase) { baseColorView = dynBase; hasDynamic = true; }
    const dynNormal = this.resolveMaterialDynamicView(material, 'normal');
    if (dynNormal) { normalView = dynNormal; hasDynamic = true; }
    const dynOrm = this.resolveMaterialDynamicView(material, 'orm');
    if (dynOrm) { ormView = dynOrm; hasDynamic = true; }
    const dynAo = this.resolveMaterialDynamicView(material, 'ao');
    if (dynAo) { aoView = dynAo; hasDynamic = true; }
    const dynRm = this.resolveMaterialDynamicView(material, 'rm');
    if (dynRm) { rmView = dynRm; hasDynamic = true; }
    const dynRough = this.resolveMaterialDynamicView(material, 'roughness');
    if (dynRough) { roughnessView = dynRough; hasDynamic = true; }
    const dynMetal = this.resolveMaterialDynamicView(material, 'metallic');
    if (dynMetal) { metallicView = dynMetal; hasDynamic = true; }
    const dynAniso = this.resolveMaterialDynamicView(material, 'anisotropy');
    if (dynAniso) { anisotropyView = dynAniso; hasDynamic = true; }
    const dynEmissive = this.resolveMaterialDynamicView(material, 'emissive');
    if (dynEmissive) { emissiveView = dynEmissive; hasDynamic = true; }
    if (hasDynamic) { applyBindGroup(true); }

    if (baseColorTextureUrl && !dynBase) {
      void this.loadTextureFromUrl(baseColorTextureUrl, 'rgba8unorm-srgb')
        .then((loadedTexture) => {
          baseColorView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load base color texture.', baseColorTextureUrl, error);
        });
    }

    if (normalTextureUrl && !dynNormal) {
      void this.loadTextureFromUrl(normalTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          normalView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load normal texture.', normalTextureUrl, error);
        });
    }

    if (ormTextureUrl && !dynOrm) {
      void this.loadTextureFromUrl(ormTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          ormView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load ORM texture.', ormTextureUrl, error);
        });
    }

    if (aoTextureUrl && !dynAo) {
      void this.loadTextureFromUrl(aoTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          aoView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load AO texture.', aoTextureUrl, error);
        });
    }

    if (rmTextureUrl && !dynRm) {
      void this.loadTextureFromUrl(rmTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          rmView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load RM texture.', rmTextureUrl, error);
        });
    }

    if (roughnessTextureUrl && !dynRough) {
      void this.loadTextureFromUrl(roughnessTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          roughnessView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load roughness texture.', roughnessTextureUrl, error);
        });
    }

    if (metallicTextureUrl && !dynMetal) {
      void this.loadTextureFromUrl(metallicTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          metallicView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load metallic texture.', metallicTextureUrl, error);
        });
    }

    if (anisotropyTextureUrl && !dynAniso) {
      void this.loadTextureFromUrl(anisotropyTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          anisotropyView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load anisotropy texture.', anisotropyTextureUrl, error);
        });
    }

    if (emissiveTextureUrl && !dynEmissive) {
      void this.loadTextureFromUrl(emissiveTextureUrl, 'rgba8unorm-srgb')
        .then((loadedTexture) => {
          emissiveView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load emissive texture.', emissiveTextureUrl, error);
        });
    }

    return gpuMesh;
  }

  private destroyGpuMesh(mesh: GpuMesh): void {
    mesh.vertexBuffer.destroy();
    mesh.indexBuffer.destroy();
    mesh.materialBuffer.destroy();
    mesh.transformBuffer.destroy();
  }

  private updateGpuMeshUniforms(inst: SceneMeshInstance, gpuMesh: GpuMesh): void {
    const geometryVersion = inst.geometry.version ?? 0;
    if (geometryVersion !== gpuMesh.geometryVersion) {
      if (inst.geometry.vertices.byteLength > gpuMesh.vertexBufferSize) {
        gpuMesh.vertexBuffer.destroy();
        gpuMesh.vertexBuffer = this.device.createBuffer({
          size: inst.geometry.vertices.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        gpuMesh.vertexBufferSize = inst.geometry.vertices.byteLength;
      }
      this.device.queue.writeBuffer(
        gpuMesh.vertexBuffer,
        0,
        inst.geometry.vertices.buffer,
        inst.geometry.vertices.byteOffset,
        inst.geometry.vertices.byteLength,
      );

      if (inst.geometry.indices.byteLength > gpuMesh.indexBufferSize) {
        gpuMesh.indexBuffer.destroy();
        gpuMesh.indexBuffer = this.device.createBuffer({
          size: inst.geometry.indices.byteLength,
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        gpuMesh.indexBufferSize = inst.geometry.indices.byteLength;
      }
      this.device.queue.writeBuffer(
        gpuMesh.indexBuffer,
        0,
        inst.geometry.indices.buffer,
        inst.geometry.indices.byteOffset,
        inst.geometry.indices.byteLength,
      );
      gpuMesh.indexCount = inst.geometry.indexCount;
      gpuMesh.geometryVersion = geometryVersion;
    }

    const materialData = this.buildMaterialData(inst.material);
    this.device.queue.writeBuffer(
      gpuMesh.materialBuffer,
      0,
      materialData.buffer,
      materialData.byteOffset,
      materialData.byteLength,
    );

    const world = inst.transform ?? mat4Identity();
    this.device.queue.writeBuffer(
      gpuMesh.transformBuffer,
      0,
      world.buffer,
      world.byteOffset,
      world.byteLength,
    );
    gpuMesh.worldTransform.set(world);
    gpuMesh.transparent = inst.material.transparent;
    gpuMesh.transparentBlendMode = resolveSceneBlendMode(inst.material);
    gpuMesh.alwaysOnTop = inst.material.alwaysOnTop === true;
    gpuMesh.castsShadows = inst.material.castsShadows;
    gpuMesh.receivesShadows = inst.material.receivesShadows;
  }

  private createMeshBindGroup(
    pipeline: GPURenderPipeline,
    materialBuffer: GPUBuffer,
    transformBuffer: GPUBuffer,
    baseColorTextureView: GPUTextureView,
    normalTextureView: GPUTextureView,
    ormTextureView: GPUTextureView,
    aoTextureView: GPUTextureView,
    rmTextureView: GPUTextureView,
    roughnessTextureView: GPUTextureView,
    metallicTextureView: GPUTextureView,
    anisotropyTextureView: GPUTextureView,
    emissiveTextureView: GPUTextureView,
  ): GPUBindGroup {
    return this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: { buffer: materialBuffer } },
        { binding: 1, resource: { buffer: transformBuffer } },
        { binding: 2, resource: baseColorTextureView },
        { binding: 3, resource: this.materialSampler },
        { binding: 4, resource: normalTextureView },
        { binding: 5, resource: ormTextureView },
        { binding: 6, resource: aoTextureView },
        { binding: 7, resource: rmTextureView },
        { binding: 8, resource: roughnessTextureView },
        { binding: 9, resource: metallicTextureView },
        { binding: 10, resource: anisotropyTextureView },
        { binding: 11, resource: emissiveTextureView },
      ],
    });
  }

  private createShadowMeshBindGroup(transformBuffer: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.shadowMapPipeline.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: transformBuffer } }],
    });
  }

  private createDepthTexture(size: number): TextureHandle {
    const texture = this.device.createTexture({
      size: { width: size, height: size, depthOrArrayLayers: 1 },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    return {
      texture,
      view: texture.createView(),
      format: 'depth24plus',
    };
  }

  private createInstancedMeshBindGroup(
    pipeline: GPURenderPipeline,
    materialBuffer: GPUBuffer,
    instancedMaterialTableBuffer: GPUBuffer,
    baseColorTextureView: GPUTextureView,
    normalTextureView: GPUTextureView,
    ormTextureView: GPUTextureView,
    aoTextureView: GPUTextureView,
    rmTextureView: GPUTextureView,
    roughnessTextureView: GPUTextureView,
    metallicTextureView: GPUTextureView,
    anisotropyTextureView: GPUTextureView,
    emissiveTextureView: GPUTextureView,
    rigPaletteBuffer?: GPUBuffer,
  ): GPUBindGroup {
    const entries: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: materialBuffer } },
      { binding: 1, resource: baseColorTextureView },
      { binding: 2, resource: this.materialSampler },
      { binding: 3, resource: normalTextureView },
      { binding: 4, resource: ormTextureView },
      { binding: 5, resource: aoTextureView },
      { binding: 6, resource: rmTextureView },
      { binding: 7, resource: roughnessTextureView },
      { binding: 8, resource: metallicTextureView },
      { binding: 9, resource: anisotropyTextureView },
      { binding: 10, resource: emissiveTextureView },
      { binding: 11, resource: { buffer: instancedMaterialTableBuffer } },
    ];
    if (rigPaletteBuffer) {
      entries.push({
        binding: 12,
        resource: { buffer: rigPaletteBuffer },
      });
    }
    return this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(1),
      entries,
    });
  }

  private resolveInstancedDrawSource(inst: SceneInstancedMesh): SceneInstancedDrawSource {
    return inst.drawSource ?? { mode: 'cpuPacked' };
  }

  private resolveInstancedDrawProfile(inst: SceneInstancedMesh): 'standard' | 'rigged' {
    const drawSource = this.resolveInstancedDrawSource(inst);
    if (drawSource.mode !== 'gpuExternal') {
      return 'standard';
    }
    return drawSource.profile === 'rigged' ? 'rigged' : 'standard';
  }

  private resolveRigResources(
    drawSource: SceneInstancedDrawSource,
  ): SceneInstancedRigResources | null {
    if (drawSource.mode !== 'gpuExternal') {
      return null;
    }
    if (drawSource.profile !== 'rigged') {
      return null;
    }
    const rig = drawSource.rig;
    if (!rig) {
      return null;
    }
    if (!rig.paletteBuffer || !Number.isFinite(rig.maxPaletteMatrices) || rig.maxPaletteMatrices <= 0) {
      return null;
    }
    return rig;
  }

  private buildExternalInstancedPipelineSignature(
    externalBuffers: SceneExternalInstanceBufferBinding[],
  ): string {
    return externalBuffers
      .map((binding) => {
        const attributes = Array.from(binding.layout.attributes);
        const attrs = attributes
          .map((attribute: GPUVertexAttribute) => `${attribute.shaderLocation}:${attribute.offset}:${attribute.format}`)
          .join('|');
        return `${binding.layout.arrayStride}:${binding.layout.stepMode ?? 'vertex'}:${attrs}`;
      })
      .join('||');
  }

  private validateExternalInstanceBuffers(
    externalBuffers: SceneExternalInstanceBufferBinding[],
    profile: 'standard' | 'rigged',
  ): boolean {
    if (externalBuffers.length === 0) {
      return false;
    }
    for (const binding of externalBuffers) {
      if (!binding.buffer) {
        return false;
      }
      const stepMode = binding.layout.stepMode ?? 'vertex';
      if (stepMode !== 'instance') {
        return false;
      }
      const attributes = Array.from(binding.layout.attributes);
      if (attributes.length === 0) {
        return false;
      }
    }

    const allAttributes = externalBuffers.flatMap((binding) => Array.from(binding.layout.attributes));
    const shaderLocations = allAttributes.map((attribute) => attribute.shaderLocation);
    const uniqueShaderLocations = new Set(shaderLocations);
    if (uniqueShaderLocations.size !== shaderLocations.length) {
      console.warn(
        'gpuExternal instance buffers contain duplicate shader locations; expected unique bindings.',
      );
      return false;
    }

    if (this.warnOnExternalLayoutMismatch) {
      const expectedLocations =
        profile === 'rigged'
          ? [4, 5, 6, 7, 8, 9, 10, 11, 12]
          : [4, 5, 6, 7, 8, 9, 10];
      const missingLocations = expectedLocations.filter(
        (location) => !uniqueShaderLocations.has(location),
      );
      if (missingLocations.length > 0) {
        console.warn(
          `gpuExternal instance buffers are missing expected sceneInstanced shader locations: ${missingLocations.join(', ')}.`,
        );
      }
    }

    return true;
  }

  private getOrCreateExternalInstancedPipeline(
    externalBuffers: SceneExternalInstanceBufferBinding[],
    profile: 'standard' | 'rigged',
  ): { signature: string; pipeline: GPURenderPipeline } {
    const signature = `${profile}::${this.buildExternalInstancedPipelineSignature(externalBuffers)}`;
    const targetCache =
      profile === 'rigged'
        ? this.externalRiggedInstancedPipelineCache
        : this.externalInstancedPipelineCache;
    const existingPipeline = targetCache.get(signature);
    if (existingPipeline) {
      return {
        signature,
        pipeline: existingPipeline,
      };
    }

    const shaderModule = this.device.createShaderModule({
      code: this.resolveShaderCode('sceneInstanced', SCENE_INSTANCED_SHADER),
    });
    const riggedVertexBuffers: GPUVertexBufferLayout[] = profile === 'rigged'
      ? [
          {
            arrayStride: SKIN_JOINT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 13, offset: 0, format: 'uint16x4' }],
          },
          {
            arrayStride: SKIN_WEIGHT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 14, offset: 0, format: 'float32x4' }],
          },
        ]
      : [];
    const pipeline = this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: shaderModule,
        entryPoint: profile === 'rigged' ? 'vsMainRigged' : 'vsMain',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
              { shaderLocation: 3, offset: 32, format: 'float32x4' },
            ],
          },
          ...riggedVertexBuffers,
          ...externalBuffers.map((binding) => binding.layout),
        ],
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }, { format: 'rgba16float' }, { format: 'rgba16float' }, { format: 'rgba16float' }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: 1 },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    targetCache.set(signature, pipeline);
    return {
      signature,
      pipeline,
    };
  }

  private uploadInstancedMesh(inst: SceneInstancedMesh): GpuInstancedMesh {
    const { geometry, material } = inst;
    const drawSource = this.resolveInstancedDrawSource(inst);
    let drawProfile = this.resolveInstancedDrawProfile(inst);
    const rigResources = this.resolveRigResources(drawSource);
    let rigEnabled = drawProfile === 'rigged';
    const geometryBounds = this.computeGeometryBounds(geometry);
    const vb = this.device.createBuffer({ size: geometry.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(vb, 0, geometry.vertices.buffer, geometry.vertices.byteOffset, geometry.vertices.byteLength);
    const ib = this.device.createBuffer({ size: geometry.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(ib, 0, geometry.indices.buffer, geometry.indices.byteOffset, geometry.indices.byteLength);

    const matData = this.buildMaterialData(material);
    const mb = this.device.createBuffer({ size: MATERIAL_UNIFORM_FLOAT_COUNT * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(
      mb,
      0,
      matData.buffer,
      matData.byteOffset,
      matData.byteLength,
    );

    const instancedMaterialData = this.buildInstancedMaterialTableData(inst);
    const instancedMaterialTableBuffer = this.device.createBuffer({
      size: instancedMaterialData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      instancedMaterialTableBuffer,
      0,
      instancedMaterialData.buffer,
      instancedMaterialData.byteOffset,
      instancedMaterialData.byteLength,
    );

    let skinJointBuffer: GPUBuffer | null = null;
    let skinWeightBuffer: GPUBuffer | null = null;
    let skinVertexCount = 0;
    if (rigEnabled) {
      const skinning = geometry.skinning;
      if (!skinning || !rigResources) {
        console.warn('Rigged instanced profile requires geometry skinning streams and drawSource.rig resources; falling back to standard profile.');
        rigEnabled = false;
        drawProfile = 'standard';
      } else {
        const expectedJointCount = geometry.vertexCount * 4;
        const expectedWeightCount = geometry.vertexCount * 4;
        if (
          skinning.jointIndices.length < expectedJointCount ||
          skinning.jointWeights.length < expectedWeightCount
        ) {
          console.warn('Rigged instanced profile received incomplete skinning data; falling back to standard profile.');
          rigEnabled = false;
          drawProfile = 'standard';
        } else {
          skinVertexCount = geometry.vertexCount;
          skinJointBuffer = this.device.createBuffer({
            size: skinning.jointIndices.byteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
          });
          this.device.queue.writeBuffer(
            skinJointBuffer,
            0,
            skinning.jointIndices.buffer,
            skinning.jointIndices.byteOffset,
            skinning.jointIndices.byteLength,
          );
          skinWeightBuffer = this.device.createBuffer({
            size: skinning.jointWeights.byteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
          });
          this.device.queue.writeBuffer(
            skinWeightBuffer,
            0,
            skinning.jointWeights.buffer,
            skinning.jointWeights.byteOffset,
            skinning.jointWeights.byteLength,
          );
        }
      }
    }

    let instanceCount = 0;
    let instanceCapacity = 1;
    let drawSourceMode: 'cpuPacked' | 'gpuExternal' = 'cpuPacked';
    let externalInstanceBuffers: SceneExternalInstanceBufferBinding[] = [];
    let externalPipelineSignature: string | undefined;
    if (drawSource.mode === 'gpuExternal') {
      const validExternalBuffers = this.validateExternalInstanceBuffers(drawSource.instanceBuffers, drawProfile);
      if (validExternalBuffers) {
        drawSourceMode = 'gpuExternal';
        instanceCount = Math.max(0, Math.floor(drawSource.instanceCount));
        externalInstanceBuffers = drawSource.instanceBuffers;
        const pipelineMeta = this.getOrCreateExternalInstancedPipeline(externalInstanceBuffers, drawProfile);
        externalPipelineSignature = pipelineMeta.signature;
      } else {
        console.warn(
          'Invalid gpuExternal instance buffer definitions detected; falling back to cpuPacked mode.',
        );
      }
    }
    if (drawProfile === 'rigged' && drawSourceMode !== 'gpuExternal') {
      console.warn('Rigged instanced profile requires gpuExternal draw source; falling back to standard cpuPacked profile.');
      drawProfile = 'standard';
      rigEnabled = false;
    }
    if (drawSourceMode === 'cpuPacked') {
      instanceCount = Math.max(0, inst.instanceTransforms.length);
      instanceCapacity = Math.max(instanceCount, 1);
    } else {
      instanceCapacity = 1;
    }
    const packed = this.packInstancedVertexData(inst, instanceCount, drawSourceMode);
    const instanceBuffer = this.device.createBuffer({
      size: packed.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    if (drawSourceMode === 'cpuPacked') {
      this.device.queue.writeBuffer(instanceBuffer, 0, packed.buffer, packed.byteOffset, packed.byteLength);
    }

    const gpuMesh: GpuInstancedMesh = {
      vertexBuffer: vb,
      vertexBufferSize: geometry.vertices.byteLength,
      indexBuffer: ib,
      indexBufferSize: geometry.indices.byteLength,
      geometryVersion: geometry.version ?? 0,
      skinJointBuffer,
      skinWeightBuffer,
      skinVertexCount,
      rigPaletteBuffer: rigEnabled && rigResources ? rigResources.paletteBuffer : null,
      rigPaletteMaxMatrices: rigEnabled && rigResources ? Math.floor(rigResources.maxPaletteMatrices) : 0,
      rigEnabled,
      indexCount: geometry.indexCount,
      instanceBuffer,
      instanceCapacity,
      instanceCount,
      drawProfile,
      drawSourceMode,
      externalInstanceBuffers,
      externalPipelineSignature,
      materialBuffer: mb,
      instancedMaterialTableBuffer,
      instancedMaterialCount: instancedMaterialData.length / INSTANCED_MATERIAL_RECORD_FLOAT_COUNT,
      baseColorArrayId: undefined,
      baseColorView: this.whiteTextureArrayView,
      normalView: this.flatNormalTexture.view,
      ormView: this.ormDefaultTexture.view,
      aoView: this.whiteTexture.view,
      rmView: this.whiteTexture.view,
      roughnessView: this.whiteTexture.view,
      metallicView: this.whiteTexture.view,
      anisotropyView: this.whiteTexture.view,
      emissiveView: this.whiteTexture.view,
      meshBindGroup: this.createInstancedMeshBindGroup(
        this.sceneInstancedPipeline,
        mb,
        instancedMaterialTableBuffer,
        this.whiteTextureArrayView,
        this.flatNormalTexture.view,
        this.ormDefaultTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
        this.whiteTexture.view,
      ),
      riggedMeshBindGroup: rigEnabled
        ? this.createInstancedMeshBindGroup(
            this.sceneInstancedRiggedPipeline,
            mb,
            instancedMaterialTableBuffer,
            this.whiteTextureArrayView,
            this.flatNormalTexture.view,
            this.ormDefaultTexture.view,
            this.whiteTexture.view,
            this.whiteTexture.view,
            this.whiteTexture.view,
            this.whiteTexture.view,
            this.whiteTexture.view,
            this.whiteTexture.view,
            rigResources?.paletteBuffer ?? this.rigPaletteFallbackBuffer,
          )
        : null,
      transparent: inst.material.transparent,
      transparentBlendMode: resolveSceneBlendMode(inst.material),
      alwaysOnTop: inst.material.alwaysOnTop === true,
      castsShadows: inst.material.castsShadows,
      localBoundsCenter: geometryBounds.center,
      localBoundsRadius: geometryBounds.radius,
      worldBoundsCenter: [0, 0, 0],
      worldBoundsRadius: 0,
    };

    this.updateInstancedWorldBounds(inst, gpuMesh, drawSource);

    const baseColorTextureArray = this.resolveInstancedBaseColorTextureArray(inst);
    const baseColorTextureUrl = this.resolveMaterialTextureUrl(material, 'baseColor');
    const normalTextureUrl = this.resolveMaterialTextureUrl(material, 'normal');
    const ormTextureUrl = this.resolveMaterialTextureUrl(material, 'orm');
    const aoTextureUrl = this.resolveMaterialTextureUrl(material, 'ao');
    const rmTextureUrl = this.resolveMaterialTextureUrl(material, 'rm');
    const roughnessTextureUrl = this.resolveMaterialTextureUrl(material, 'roughness');
    const metallicTextureUrl = this.resolveMaterialTextureUrl(material, 'metallic');
    const anisotropyTextureUrl = this.resolveMaterialTextureUrl(material, 'anisotropy');
    const emissiveTextureUrl = this.resolveMaterialTextureUrl(material, 'emissive');

    let baseColorView = this.whiteTextureArrayView;
    let normalView = this.flatNormalTexture.view;
    let ormView = this.ormDefaultTexture.view;
    let aoView = this.whiteTexture.view;
    let rmView = this.whiteTexture.view;
    let roughnessView = this.whiteTexture.view;
    let metallicView = this.whiteTexture.view;
    let anisotropyView = this.whiteTexture.view;
    let emissiveView = this.whiteTexture.view;
    const applyBindGroup = (): void => {
      if (this.disposed || !this.gpuInstancedMeshCache.has(inst)) { return; }
      gpuMesh.baseColorArrayId = baseColorTextureArray.arrayId;
      gpuMesh.baseColorView = baseColorView;
      gpuMesh.normalView = normalView;
      gpuMesh.ormView = ormView;
      gpuMesh.aoView = aoView;
      gpuMesh.rmView = rmView;
      gpuMesh.roughnessView = roughnessView;
      gpuMesh.metallicView = metallicView;
      gpuMesh.anisotropyView = anisotropyView;
      gpuMesh.emissiveView = emissiveView;
      gpuMesh.meshBindGroup = this.createInstancedMeshBindGroup(
        this.sceneInstancedPipeline,
        mb,
        gpuMesh.instancedMaterialTableBuffer,
        baseColorView,
        normalView,
        ormView,
        aoView,
        rmView,
        roughnessView,
        metallicView,
        anisotropyView,
        emissiveView,
      );
      if (gpuMesh.rigEnabled) {
        gpuMesh.riggedMeshBindGroup = this.createInstancedMeshBindGroup(
          this.sceneInstancedRiggedPipeline,
          mb,
          gpuMesh.instancedMaterialTableBuffer,
          baseColorView,
          normalView,
          ormView,
          aoView,
          rmView,
          roughnessView,
          metallicView,
          anisotropyView,
          emissiveView,
          gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
        );
      }
    };

    if (baseColorTextureArray.urls) {
      void this.loadTextureArrayFromUrls(baseColorTextureArray.urls, 'rgba8unorm-srgb')
        .then((loadedTexture) => {
          baseColorView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced base color texture array.', baseColorTextureArray.arrayId, error);
        });
    } else if (baseColorTextureUrl) {
      void this.loadTextureArrayFromUrls([baseColorTextureUrl], 'rgba8unorm-srgb')
        .then((loadedTexture) => {
          baseColorView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced base color texture.', baseColorTextureUrl, error);
        });
    }

    if (normalTextureUrl) {
      void this.loadTextureFromUrl(normalTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          normalView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced normal texture.', normalTextureUrl, error);
        });
    }

    if (ormTextureUrl) {
      void this.loadTextureFromUrl(ormTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          ormView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced ORM texture.', ormTextureUrl, error);
        });
    }

    if (aoTextureUrl) {
      void this.loadTextureFromUrl(aoTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          aoView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced AO texture.', aoTextureUrl, error);
        });
    }

    if (rmTextureUrl) {
      void this.loadTextureFromUrl(rmTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          rmView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced RM texture.', rmTextureUrl, error);
        });
    }

    if (roughnessTextureUrl) {
      void this.loadTextureFromUrl(roughnessTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          roughnessView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced roughness texture.', roughnessTextureUrl, error);
        });
    }

    if (metallicTextureUrl) {
      void this.loadTextureFromUrl(metallicTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          metallicView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced metallic texture.', metallicTextureUrl, error);
        });
    }

    if (anisotropyTextureUrl) {
      void this.loadTextureFromUrl(anisotropyTextureUrl, 'rgba8unorm')
        .then((loadedTexture) => {
          anisotropyView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced anisotropy texture.', anisotropyTextureUrl, error);
        });
    }

    if (emissiveTextureUrl) {
      void this.loadTextureFromUrl(emissiveTextureUrl, 'rgba8unorm-srgb')
        .then((loadedTexture) => {
          emissiveView = loadedTexture.view;
          applyBindGroup();
        })
        .catch((error: unknown) => {
          console.warn('Failed to load instanced emissive texture.', emissiveTextureUrl, error);
        });
    }

    return gpuMesh;
  }

  private destroyGpuInstancedMesh(mesh: GpuInstancedMesh): void {
    mesh.vertexBuffer.destroy();
    mesh.indexBuffer.destroy();
    mesh.skinJointBuffer?.destroy();
    mesh.skinWeightBuffer?.destroy();
    mesh.materialBuffer.destroy();
    mesh.instancedMaterialTableBuffer.destroy();
    mesh.instanceBuffer.destroy();
  }

  private updateGpuInstancedMeshUniforms(inst: SceneInstancedMesh, gpuMesh: GpuInstancedMesh): void {
    const geometryVersion = inst.geometry.version ?? 0;
    if (geometryVersion !== gpuMesh.geometryVersion) {
      if (inst.geometry.vertices.byteLength > gpuMesh.vertexBufferSize) {
        gpuMesh.vertexBuffer.destroy();
        gpuMesh.vertexBuffer = this.device.createBuffer({
          size: inst.geometry.vertices.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        gpuMesh.vertexBufferSize = inst.geometry.vertices.byteLength;
      }
      this.device.queue.writeBuffer(
        gpuMesh.vertexBuffer,
        0,
        inst.geometry.vertices.buffer,
        inst.geometry.vertices.byteOffset,
        inst.geometry.vertices.byteLength,
      );

      if (inst.geometry.indices.byteLength > gpuMesh.indexBufferSize) {
        gpuMesh.indexBuffer.destroy();
        gpuMesh.indexBuffer = this.device.createBuffer({
          size: inst.geometry.indices.byteLength,
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        gpuMesh.indexBufferSize = inst.geometry.indices.byteLength;
      }
      this.device.queue.writeBuffer(
        gpuMesh.indexBuffer,
        0,
        inst.geometry.indices.buffer,
        inst.geometry.indices.byteOffset,
        inst.geometry.indices.byteLength,
      );
      gpuMesh.indexCount = inst.geometry.indexCount;
      gpuMesh.geometryVersion = geometryVersion;
    }

    gpuMesh.transparent = inst.material.transparent;
    gpuMesh.transparentBlendMode = resolveSceneBlendMode(inst.material);
    gpuMesh.alwaysOnTop = inst.material.alwaysOnTop === true;
    gpuMesh.castsShadows = inst.material.castsShadows;
    const drawSource = this.resolveInstancedDrawSource(inst);
    const drawProfile = this.resolveInstancedDrawProfile(inst);
    const rigResources = this.resolveRigResources(drawSource);
    const effectiveDrawProfile: 'standard' | 'rigged' =
      drawProfile === 'rigged' && rigResources && inst.geometry.skinning ? 'rigged' : 'standard';
    gpuMesh.drawProfile = effectiveDrawProfile;
    gpuMesh.rigEnabled = effectiveDrawProfile === 'rigged';
    gpuMesh.rigPaletteBuffer = gpuMesh.rigEnabled ? rigResources?.paletteBuffer ?? null : null;
    gpuMesh.rigPaletteMaxMatrices = gpuMesh.rigEnabled
      ? Math.max(1, Math.floor(rigResources?.maxPaletteMatrices ?? 1))
      : 0;
    if (gpuMesh.rigEnabled) {
      const skinning = inst.geometry.skinning;
      if (
        skinning &&
        (!gpuMesh.skinJointBuffer || !gpuMesh.skinWeightBuffer || gpuMesh.skinVertexCount !== inst.geometry.vertexCount)
      ) {
        gpuMesh.skinJointBuffer?.destroy();
        gpuMesh.skinWeightBuffer?.destroy();
        gpuMesh.skinJointBuffer = this.device.createBuffer({
          size: skinning.jointIndices.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.device.queue.writeBuffer(
          gpuMesh.skinJointBuffer,
          0,
          skinning.jointIndices.buffer,
          skinning.jointIndices.byteOffset,
          skinning.jointIndices.byteLength,
        );
        gpuMesh.skinWeightBuffer = this.device.createBuffer({
          size: skinning.jointWeights.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.device.queue.writeBuffer(
          gpuMesh.skinWeightBuffer,
          0,
          skinning.jointWeights.buffer,
          skinning.jointWeights.byteOffset,
          skinning.jointWeights.byteLength,
        );
        gpuMesh.skinVertexCount = inst.geometry.vertexCount;
      }
    } else {
      gpuMesh.skinJointBuffer?.destroy();
      gpuMesh.skinWeightBuffer?.destroy();
      gpuMesh.skinJointBuffer = null;
      gpuMesh.skinWeightBuffer = null;
      gpuMesh.skinVertexCount = 0;
    }
    const materialData = this.buildMaterialData(inst.material);
    this.device.queue.writeBuffer(
      gpuMesh.materialBuffer,
      0,
      materialData.buffer,
      materialData.byteOffset,
      materialData.byteLength,
    );

    const nextBaseColorArray = this.resolveInstancedBaseColorTextureArray(inst);
    const nextBaseColorTextureUrl = this.resolveMaterialTextureUrl(inst.material, 'baseColor');
    if (nextBaseColorArray.arrayId !== gpuMesh.baseColorArrayId) {
      if (nextBaseColorArray.urls) {
        void this.loadTextureArrayFromUrls(nextBaseColorArray.urls, 'rgba8unorm-srgb')
          .then((loadedTexture) => {
            gpuMesh.baseColorArrayId = nextBaseColorArray.arrayId;
            gpuMesh.baseColorView = loadedTexture.view;
            gpuMesh.meshBindGroup = this.createInstancedMeshBindGroup(
              this.sceneInstancedPipeline,
              gpuMesh.materialBuffer,
              gpuMesh.instancedMaterialTableBuffer,
              gpuMesh.baseColorView,
              gpuMesh.normalView,
              gpuMesh.ormView,
              gpuMesh.aoView,
              gpuMesh.rmView,
              gpuMesh.roughnessView,
              gpuMesh.metallicView,
              gpuMesh.anisotropyView,
              gpuMesh.emissiveView,
            );
            if (gpuMesh.rigEnabled) {
              gpuMesh.riggedMeshBindGroup = this.createInstancedMeshBindGroup(
                this.sceneInstancedRiggedPipeline,
                gpuMesh.materialBuffer,
                gpuMesh.instancedMaterialTableBuffer,
                gpuMesh.baseColorView,
                gpuMesh.normalView,
                gpuMesh.ormView,
                gpuMesh.aoView,
                gpuMesh.rmView,
                gpuMesh.roughnessView,
                gpuMesh.metallicView,
                gpuMesh.anisotropyView,
                gpuMesh.emissiveView,
                gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
              );
            }
          })
          .catch((error: unknown) => {
            console.warn('Failed to update instanced base color texture array.', nextBaseColorArray.arrayId, error);
          });
      } else if (nextBaseColorTextureUrl) {
        void this.loadTextureArrayFromUrls([nextBaseColorTextureUrl], 'rgba8unorm-srgb')
          .then((loadedTexture) => {
            gpuMesh.baseColorArrayId = undefined;
            gpuMesh.baseColorView = loadedTexture.view;
            gpuMesh.meshBindGroup = this.createInstancedMeshBindGroup(
              this.sceneInstancedPipeline,
              gpuMesh.materialBuffer,
              gpuMesh.instancedMaterialTableBuffer,
              gpuMesh.baseColorView,
              gpuMesh.normalView,
              gpuMesh.ormView,
              gpuMesh.aoView,
              gpuMesh.rmView,
              gpuMesh.roughnessView,
              gpuMesh.metallicView,
              gpuMesh.anisotropyView,
              gpuMesh.emissiveView,
            );
            if (gpuMesh.rigEnabled) {
              gpuMesh.riggedMeshBindGroup = this.createInstancedMeshBindGroup(
                this.sceneInstancedRiggedPipeline,
                gpuMesh.materialBuffer,
                gpuMesh.instancedMaterialTableBuffer,
                gpuMesh.baseColorView,
                gpuMesh.normalView,
                gpuMesh.ormView,
                gpuMesh.aoView,
                gpuMesh.rmView,
                gpuMesh.roughnessView,
                gpuMesh.metallicView,
                gpuMesh.anisotropyView,
                gpuMesh.emissiveView,
                gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
              );
            }
          })
          .catch((error: unknown) => {
            console.warn('Failed to update instanced base color texture.', nextBaseColorTextureUrl, error);
          });
      } else {
        gpuMesh.baseColorArrayId = undefined;
        gpuMesh.baseColorView = this.whiteTextureArrayView;
        gpuMesh.meshBindGroup = this.createInstancedMeshBindGroup(
          this.sceneInstancedPipeline,
          gpuMesh.materialBuffer,
          gpuMesh.instancedMaterialTableBuffer,
          gpuMesh.baseColorView,
          gpuMesh.normalView,
          gpuMesh.ormView,
          gpuMesh.aoView,
          gpuMesh.rmView,
          gpuMesh.roughnessView,
          gpuMesh.metallicView,
          gpuMesh.anisotropyView,
          gpuMesh.emissiveView,
        );
        gpuMesh.riggedMeshBindGroup = gpuMesh.rigEnabled
          ? this.createInstancedMeshBindGroup(
              this.sceneInstancedRiggedPipeline,
              gpuMesh.materialBuffer,
              gpuMesh.instancedMaterialTableBuffer,
              gpuMesh.baseColorView,
              gpuMesh.normalView,
              gpuMesh.ormView,
              gpuMesh.aoView,
              gpuMesh.rmView,
              gpuMesh.roughnessView,
              gpuMesh.metallicView,
              gpuMesh.anisotropyView,
              gpuMesh.emissiveView,
              gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
            )
          : null;
      }
    }

    const instancedMaterialData = this.buildInstancedMaterialTableData(inst);
    const nextMaterialCount = instancedMaterialData.length / INSTANCED_MATERIAL_RECORD_FLOAT_COUNT;
    if (nextMaterialCount !== gpuMesh.instancedMaterialCount) {
      gpuMesh.instancedMaterialTableBuffer.destroy();
      gpuMesh.instancedMaterialTableBuffer = this.device.createBuffer({
        size: instancedMaterialData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      gpuMesh.instancedMaterialCount = nextMaterialCount;
      gpuMesh.meshBindGroup = this.createInstancedMeshBindGroup(
        this.sceneInstancedPipeline,
        gpuMesh.materialBuffer,
        gpuMesh.instancedMaterialTableBuffer,
        gpuMesh.baseColorView,
        gpuMesh.normalView,
        gpuMesh.ormView,
        gpuMesh.aoView,
        gpuMesh.rmView,
        gpuMesh.roughnessView,
        gpuMesh.metallicView,
        gpuMesh.anisotropyView,
        gpuMesh.emissiveView,
      );
      gpuMesh.riggedMeshBindGroup = gpuMesh.rigEnabled
        ? this.createInstancedMeshBindGroup(
            this.sceneInstancedRiggedPipeline,
            gpuMesh.materialBuffer,
            gpuMesh.instancedMaterialTableBuffer,
            gpuMesh.baseColorView,
            gpuMesh.normalView,
            gpuMesh.ormView,
            gpuMesh.aoView,
            gpuMesh.rmView,
            gpuMesh.roughnessView,
            gpuMesh.metallicView,
            gpuMesh.anisotropyView,
            gpuMesh.emissiveView,
            gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
          )
        : null;
    }
    this.device.queue.writeBuffer(
      gpuMesh.instancedMaterialTableBuffer,
      0,
      instancedMaterialData.buffer,
      instancedMaterialData.byteOffset,
      instancedMaterialData.byteLength,
    );
    gpuMesh.riggedMeshBindGroup = gpuMesh.rigEnabled
      ? this.createInstancedMeshBindGroup(
          this.sceneInstancedRiggedPipeline,
          gpuMesh.materialBuffer,
          gpuMesh.instancedMaterialTableBuffer,
          gpuMesh.baseColorView,
          gpuMesh.normalView,
          gpuMesh.ormView,
          gpuMesh.aoView,
          gpuMesh.rmView,
          gpuMesh.roughnessView,
          gpuMesh.metallicView,
          gpuMesh.anisotropyView,
          gpuMesh.emissiveView,
          gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
        )
      : null;

    if (drawSource.mode === 'gpuExternal') {
      const validExternalBuffers = this.validateExternalInstanceBuffers(drawSource.instanceBuffers, effectiveDrawProfile);
      if (validExternalBuffers) {
        gpuMesh.drawSourceMode = 'gpuExternal';
        gpuMesh.externalInstanceBuffers = drawSource.instanceBuffers;
        gpuMesh.instanceCount = Math.max(0, Math.floor(drawSource.instanceCount));
        const pipelineMeta = this.getOrCreateExternalInstancedPipeline(gpuMesh.externalInstanceBuffers, effectiveDrawProfile);
        gpuMesh.externalPipelineSignature = pipelineMeta.signature;
      } else {
        console.warn(
          'Invalid gpuExternal instance buffer definitions detected during update; falling back to cpuPacked mode.',
        );
        gpuMesh.drawSourceMode = 'cpuPacked';
        gpuMesh.externalInstanceBuffers = [];
        gpuMesh.externalPipelineSignature = undefined;
      }
    }

    if (drawSource.mode !== 'gpuExternal' || gpuMesh.drawSourceMode !== 'gpuExternal') {
      gpuMesh.drawSourceMode = 'cpuPacked';
      if (drawProfile === 'rigged') {
        // Rigged instanced path requires explicit per-instance rig streams via gpuExternal.
        gpuMesh.drawProfile = 'standard';
        gpuMesh.rigEnabled = false;
      }
      gpuMesh.externalInstanceBuffers = [];
      gpuMesh.externalPipelineSignature = undefined;
      const instanceCount = Math.max(0, inst.instanceTransforms.length);
      if (instanceCount > gpuMesh.instanceCapacity) {
        gpuMesh.instanceBuffer.destroy();
        const newCapacity = Math.max(instanceCount, gpuMesh.instanceCapacity * 2, 1);
        gpuMesh.instanceBuffer = this.device.createBuffer({
          size: newCapacity * INSTANCE_STRIDE_FLOAT_COUNT * 4,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        gpuMesh.instanceCapacity = newCapacity;
      }

      const packed = this.packInstancedVertexData(inst, instanceCount, 'cpuPacked');
      this.device.queue.writeBuffer(
        gpuMesh.instanceBuffer,
        0,
        packed.buffer,
        packed.byteOffset,
        packed.byteLength,
      );
      gpuMesh.instanceCount = instanceCount;
    }

    this.updateInstancedWorldBounds(inst, gpuMesh, drawSource);
  }

  private packInstancedVertexData(
    inst: SceneInstancedMesh,
    instanceCount: number,
    drawSourceMode: 'cpuPacked' | 'gpuExternal',
  ): Float32Array {
    if (drawSourceMode === 'gpuExternal') {
      return new Float32Array(INSTANCE_STRIDE_FLOAT_COUNT);
    }
    const requiredSize = Math.max(INSTANCE_STRIDE_FLOAT_COUNT, instanceCount * INSTANCE_STRIDE_FLOAT_COUNT);
    if (requiredSize > this.instancedPackScratch.length) {
      this.instancedPackScratch = new Float32Array(requiredSize);
    }
    const packed = this.instancedPackScratch;
    const custom0 = inst.instanceCustomData?.custom0;
    const custom1 = inst.instanceCustomData?.custom1;
    const materialIndices = inst.instanceMaterialIndices;

    for (let index = 0; index < instanceCount; index += 1) {
      const instanceBase = index * INSTANCE_STRIDE_FLOAT_COUNT;
      packed.set(inst.instanceTransforms[index], instanceBase);

      const custom0Offset = instanceBase + INSTANCE_TRANSFORM_FLOAT_COUNT;
      const custom0Value = custom0?.[index] ?? [1, 1, 1, 1];
      packed[custom0Offset + 0] = custom0Value[0];
      packed[custom0Offset + 1] = custom0Value[1];
      packed[custom0Offset + 2] = custom0Value[2];
      packed[custom0Offset + 3] = custom0Value[3];

      const custom1Offset = custom0Offset + INSTANCE_CUSTOM_FLOAT_COUNT;
      const custom1Value = custom1?.[index] ?? [1, 1, 1, 1];
      packed[custom1Offset + 0] = custom1Value[0];
      packed[custom1Offset + 1] = custom1Value[1];
      packed[custom1Offset + 2] = custom1Value[2];
      packed[custom1Offset + 3] = custom1Value[3];

      const materialIndexOffset = custom1Offset + INSTANCE_CUSTOM_FLOAT_COUNT;
      packed[materialIndexOffset] = materialIndices?.[index] ?? 0;
    }

    return packed.subarray(0, requiredSize);
  }

  private resolveInstancedBaseColorTextureArray(inst: SceneInstancedMesh): { arrayId?: string; urls?: string[] } {
    const sourceMaterials =
      inst.instanceMaterials && inst.instanceMaterials.length > 0 ? inst.instanceMaterials : [inst.material];
    let selectedArrayId: string | undefined;
    for (const material of sourceMaterials) {
      const candidateArrayId = material.textureArrayIds?.baseColor;
      if (!candidateArrayId) {
        continue;
      }
      if (!selectedArrayId) {
        selectedArrayId = candidateArrayId;
      } else if (selectedArrayId !== candidateArrayId) {
        console.warn(
          'Instanced mesh has mixed baseColor texture-array IDs; using first ID only for this draw.',
          selectedArrayId,
          candidateArrayId,
        );
      }
    }

    if (!selectedArrayId) {
      return {};
    }

    const urls = this.sceneTextureArrayLibrary[selectedArrayId];
    if (!urls || urls.length === 0) {
      console.warn('Instanced baseColor texture-array ID was not found in scene textureArrayLibrary.', selectedArrayId);
      return {};
    }

    return {
      arrayId: selectedArrayId,
      urls,
    };
  }

  private buildInstancedMaterialTableData(inst: SceneInstancedMesh): Float32Array {
    const sourceMaterials =
      inst.instanceMaterials && inst.instanceMaterials.length > 0 ? inst.instanceMaterials : [inst.material];
    const requiredSize = Math.max(INSTANCED_MATERIAL_RECORD_FLOAT_COUNT, sourceMaterials.length * INSTANCED_MATERIAL_RECORD_FLOAT_COUNT);
    if (requiredSize > this.instancedMaterialTableScratch.length) {
      this.instancedMaterialTableScratch = new Float32Array(requiredSize);
    }
    const packed = this.instancedMaterialTableScratch;

    for (let index = 0; index < sourceMaterials.length; index += 1) {
      const material = sourceMaterials[index];
      const base = index * INSTANCED_MATERIAL_RECORD_FLOAT_COUNT;

      packed[base + 0] = material.baseColor[0];
      packed[base + 1] = material.baseColor[1];
      packed[base + 2] = material.baseColor[2];
      packed[base + 3] = material.baseColor[3];

      packed[base + 4] = material.uvScaleOffset[0];
      packed[base + 5] = material.uvScaleOffset[1];
      packed[base + 6] = material.uvScaleOffset[2];
      packed[base + 7] = material.uvScaleOffset[3];

      packed[base + 8] = material.emissive[0];
      packed[base + 9] = material.emissive[1];
      packed[base + 10] = material.emissive[2];
      packed[base + 11] = material.emissiveIntensity;

      packed[base + 12] = material.metallic;
      packed[base + 13] = material.roughness;
      packed[base + 14] = material.twoSided ? 1 : 0;
      packed[base + 15] = material.transparent ? 1 : 0;

      packed[base + 16] = material.receivesShadows ? 1 : 0;
      packed[base + 17] = Math.max(0, material.textureArrayLayers?.baseColor ?? 0);
      packed[base + 18] = material.textures.normal || material.textureIds?.normal ? 1 : 0;
      packed[base + 19] = 0;
      packed[base + 20] = material.clearCoatFactor ?? 0;
      packed[base + 21] = material.clearCoatRoughness ?? 0;
      packed[base + 22] = material.anisotropyStrength ?? 0;
      packed[base + 23] = material.anisotropyRotation ?? 0;

      packed[base + 24] = material.refractionStrength ?? 1;
      packed[base + 25] = material.ior ?? 1.5;
      packed[base + 26] = material.refractionSteps ?? 6;
      packed[base + 27] = material.refractionDepthBias ?? 0.0015;
    }

    return packed.subarray(0, requiredSize);
  }

  private buildMaterialData(material: PbrMaterial): Float32Array {
    const d = this.materialDataScratch;
    d[0] = material.baseColor[0]; d[1] = material.baseColor[1]; d[2] = material.baseColor[2]; d[3] = material.baseColor[3];
    d[4] = material.uvScaleOffset[0]; d[5] = material.uvScaleOffset[1]; d[6] = material.uvScaleOffset[2]; d[7] = material.uvScaleOffset[3];
    d[8] = material.emissive[0]; d[9] = material.emissive[1]; d[10] = material.emissive[2]; d[11] = material.emissiveIntensity;
    d[12] = material.metallic; d[13] = material.roughness; d[14] = material.twoSided ? 1 : 0; d[15] = material.transparent ? 1 : 0;
    d[16] = material.receivesShadows ? 1 : 0; d[17] = 0; d[18] = material.textures.normal || material.textureIds?.normal ? 1 : 0; d[19] = 0;
    d[20] = material.clearCoatFactor ?? 0; d[21] = material.clearCoatRoughness ?? 0;
    d[22] = material.anisotropyStrength ?? 0; d[23] = material.anisotropyRotation ?? 0; d[24] = material.refractionStrength ?? 1; d[25] = material.ior ?? 1.5;
    d[26] = material.refractionSteps ?? 6; d[27] = material.refractionDepthBias ?? 0.0015;
    return d;
  }

  private resolveMaterialTextureUrl(
    material: PbrMaterial,
    slot: 'baseColor' | 'orm' | 'ao' | 'rm' | 'roughness' | 'metallic' | 'anisotropy' | 'normal' | 'emissive',
  ): string | undefined {
    const textureId = material.textureIds?.[slot];
    if (textureId) {
      const resolvedFromLibrary = this.sceneTextureLibrary[textureId];
      if (resolvedFromLibrary) {
        return resolvedFromLibrary;
      }
      return textureId;
    }
    return material.textures[slot];
  }

  private dynamicFormatToGpu(fmt: DynamicTextureSource['format']): GPUTextureFormat {
    switch (fmt) {
      case 'rgba8unorm': return 'rgba8unorm';
      case 'rgba16float': return 'rgba16float';
      case 'rgba8unorm-srgb':
      default: return 'rgba8unorm-srgb';
    }
  }

  /**
   * Returns the live GPUTextureView if `material.textureIds[slot]` resolves to
   * a registered dynamic texture, otherwise returns null.
   */
  private resolveMaterialDynamicView(
    material: PbrMaterial,
    slot: 'baseColor' | 'orm' | 'ao' | 'rm' | 'roughness' | 'metallic' | 'anisotropy' | 'normal' | 'emissive',
  ): GPUTextureView | null {
    const id = material.textureIds?.[slot];
    if (!id) return null;
    if (!(id in this.dynamicTextureSources)) return null;
    const entry = this.ensureDynamicTexture(id);
    return entry ? entry.view : null;
  }

  /**
   * Allocate (or reallocate on size/format change) the GPU texture backing a
   * registered dynamic-texture id. Returns null if the id is not registered.
   * The texture view is stable across frames unless size/format changes.
   */
  private ensureDynamicTexture(id: string): DynamicTextureEntry | null {
    const source = this.dynamicTextureSources[id];
    if (!source) return null;

    const format = this.dynamicFormatToGpu(source.format);
    let width: number;
    let height: number;
    if (source.kind === 'renderTarget') {
      width = Math.max(1, Math.floor(source.width));
      height = Math.max(1, Math.floor(source.height));
    } else {
      const s = source.source as { width: number; height: number };
      width = Math.max(1, Math.floor(s.width));
      height = Math.max(1, Math.floor(s.height));
    }

    const existing = this.dynamicTextures.get(id);
    if (existing && existing.format === format && existing.width === width && existing.height === height) {
      return existing;
    }
    if (existing) {
      existing.texture.destroy();
      this.dynamicTextures.delete(id);
      this.invalidateSampledBindGroupsForDynamicTextures();
    }

    const usage =
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.RENDER_ATTACHMENT;
    const texture = this.device.createTexture({
      size: { width, height, depthOrArrayLayers: 1 },
      format,
      usage,
    });
    const entry: DynamicTextureEntry = {
      texture,
      view: texture.createView(),
      format,
      width,
      height,
      kind: source.kind,
      estimatedBytes: this.estimateTextureBytes(width, height, 1, format),
    };
    this.dynamicTextures.set(id, entry);
    return entry;
  }

  /**
   * Force every cached per-mesh sampled bind group to rebuild on its next use,
   * so freshly reallocated dynamic-texture views are picked up.
   */
  private invalidateSampledBindGroupsForDynamicTextures(): void {
    this.rebuildSampledBindGroups();
  }

  /** Destroy and forget dynamic textures whose id is no longer registered. */
  private pruneStaleDynamicTextures(): void {
    for (const [id, entry] of this.dynamicTextures) {
      if (!(id in this.dynamicTextureSources)) {
        entry.texture.destroy();
        this.dynamicTextures.delete(id);
      }
    }
  }

  /**
   * If the canvas dynamic-texture source at `id` has a new version, upload it
   * to the GPU texture. No-op if already current or if `id` is not a canvas
   * kind. Implemented in Phase 2.
   */
  private uploadCanvasDynamicTexture(id: string): void {
    const source = this.dynamicTextureSources[id];
    if (!source || source.kind !== 'canvas') return;
    const entry = this.ensureDynamicTexture(id);
    if (!entry) return;
    if (entry.uploadedVersion === source.version) return;
    this.device.queue.copyExternalImageToTexture(
      { source: source.source, flipY: source.flipY ?? false },
      { texture: entry.texture, premultipliedAlpha: source.premultipliedAlpha ?? true },
      { width: entry.width, height: entry.height, depthOrArrayLayers: 1 },
    );
    entry.uploadedVersion = source.version;
  }

  private applyEnvironmentMap(envMap: RenderScene['environmentMap']): void {
    if (!envMap || !envMap.textureId) {
      this.environmentMapEnabled = false;
      this.environmentMapIntensity = 1;
      this.environmentMapTextureId = null;
      this.environmentMapView = null;
      this.compositeBindGroup = null;
      return;
    }
    this.environmentMapIntensity = Math.max(0, envMap.intensity ?? 1);
    if (this.environmentMapTextureId === envMap.textureId && this.environmentMapView) {
      this.environmentMapEnabled = true;
      this.compositeBindGroup = null;
      return;
    }
    this.environmentMapTextureId = envMap.textureId;
    const url = this.sceneTextureLibrary[envMap.textureId] ?? envMap.textureId;
    if (!url) {
      this.environmentMapEnabled = false;
      this.environmentMapView = null;
      this.compositeBindGroup = null;
      return;
    }
    this.environmentMapEnabled = false;
    this.environmentMapView = null;
    this.compositeBindGroup = null;
    void this.loadTextureFromUrl(url, 'rgba8unorm-srgb')
      .then((loaded) => {
        if (this.disposed || this.environmentMapTextureId !== envMap.textureId) return;
        this.environmentMapView = loaded.view;
        this.environmentMapEnabled = true;
        // Force a composite bind group rebuild on the next frame.
        this.compositeBindGroup = null;
      })
      .catch((error: unknown) => {
        console.warn('Failed to load environment map texture.', url, error);
      });
  }

  private createSingleLayerArrayView(texture: GPUTexture): GPUTextureView {
    return texture.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: 1 });
  }

  private createSolidTexture(
    r: number,
    g: number,
    b: number,
    a: number,
    format: GPUTextureFormat,
  ): LoadedTexture {
    const texture = this.device.createTexture({
      size: { width: 1, height: 1, depthOrArrayLayers: 1 },
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const bytes = new Uint8Array([r, g, b, a]);
    this.device.queue.writeTexture(
      { texture },
      bytes,
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: 1 },
    );
    return {
      texture,
      view: texture.createView(),
      estimatedBytes: 4,
    };
  }

  private estimateTextureBytes(
    width: number,
    height: number,
    depthOrArrayLayers: number,
    format: GPUTextureFormat,
  ): number {
    const safeWidth = Math.max(1, Math.floor(width));
    const safeHeight = Math.max(1, Math.floor(height));
    const safeDepth = Math.max(1, Math.floor(depthOrArrayLayers));
    const bytesPerPixel = format === 'rgba16float' ? 8 : 4;
    return safeWidth * safeHeight * safeDepth * bytesPerPixel;
  }

  /**
   * Update the live LOD configuration. `maxTextureSize`,
   * `preferCompressedTextures`, and `allowedCompressedFormats` take
   * effect immediately for *future* texture loads (already-uploaded
   * textures keep their original cap). When `mipLodBias`,
   * `maxAnisotropy`, or the master `enabled` flag changes, the material
   * and environment samplers are re-created and every cached per-mesh
   * bind group that referenced the old sampler is rebuilt against the
   * new one, so the changes are visible on the next frame without a
   * renderer reload. `tessellationFactor` still requires re-creating
   * geometry (host responsibility).
   */
  applyLodConfig(lod: LodConfig): void {
    const previous = this.lodConfig;
    this.lodConfig = lod;
    const samplerChanged =
      previous.enabled !== lod.enabled ||
      previous.mipLodBias !== lod.mipLodBias ||
      previous.maxAnisotropy !== lod.maxAnisotropy;
    if (samplerChanged) {
      this.materialSampler = this.device.createSampler(buildMaterialSamplerDescriptor(lod));
      this.environmentSampler = this.device.createSampler(buildEnvironmentSamplerDescriptor(lod));
      this.rebuildSampledBindGroups();
    }
  }

  /**
   * Rebuild every cached per-mesh / per-instanced-mesh bind group that
   * references `materialSampler`. Called from `applyLodConfig` when
   * sampler-relevant LOD fields change. Bind groups created on demand
   * each frame (transparent variants for non-default blend modes,
   * gpuExternal pipelines, post composite) pick up the new sampler
   * automatically on the next draw and do not need explicit rebuilding
   * here.
   */
  private rebuildSampledBindGroups(): void {
    for (const gpuMesh of this.gpuMeshCache.values()) {
      gpuMesh.meshBindGroup = this.createMeshBindGroup(
        this.scenePipeline,
        gpuMesh.materialBuffer,
        gpuMesh.transformBuffer,
        gpuMesh.baseColorView,
        gpuMesh.normalView,
        gpuMesh.ormView,
        gpuMesh.aoView,
        gpuMesh.rmView,
        gpuMesh.roughnessView,
        gpuMesh.metallicView,
        gpuMesh.anisotropyView,
        gpuMesh.emissiveView,
      );
      gpuMesh.transparentMeshBindGroup = this.createMeshBindGroup(
        this.sceneTransparentPipeline,
        gpuMesh.materialBuffer,
        gpuMesh.transformBuffer,
        gpuMesh.baseColorView,
        gpuMesh.normalView,
        gpuMesh.ormView,
        gpuMesh.aoView,
        gpuMesh.rmView,
        gpuMesh.roughnessView,
        gpuMesh.metallicView,
        gpuMesh.anisotropyView,
        gpuMesh.emissiveView,
      );
      gpuMesh.transparentExtraMeshBindGroups.clear();
    }
    for (const gpuMesh of this.gpuInstancedMeshCache.values()) {
      gpuMesh.meshBindGroup = this.createInstancedMeshBindGroup(
        this.sceneInstancedPipeline,
        gpuMesh.materialBuffer,
        gpuMesh.instancedMaterialTableBuffer,
        gpuMesh.baseColorView,
        gpuMesh.normalView,
        gpuMesh.ormView,
        gpuMesh.aoView,
        gpuMesh.rmView,
        gpuMesh.roughnessView,
        gpuMesh.metallicView,
        gpuMesh.anisotropyView,
        gpuMesh.emissiveView,
      );
      if (gpuMesh.rigEnabled) {
        gpuMesh.riggedMeshBindGroup = this.createInstancedMeshBindGroup(
          this.sceneInstancedRiggedPipeline,
          gpuMesh.materialBuffer,
          gpuMesh.instancedMaterialTableBuffer,
          gpuMesh.baseColorView,
          gpuMesh.normalView,
          gpuMesh.ormView,
          gpuMesh.aoView,
          gpuMesh.rmView,
          gpuMesh.roughnessView,
          gpuMesh.metallicView,
          gpuMesh.anisotropyView,
          gpuMesh.emissiveView,
          gpuMesh.rigPaletteBuffer ?? this.rigPaletteFallbackBuffer,
        );
      }
    }
  }

  /**
   * Return the compressed texture families the device exposes. Surfaces
   * the read-only result to the HUD so users see which native formats
   * are actually candidates for the `Allowed compressed formats`
   * whitelist.
   */
  getSupportedCompressedTextureFamilies(): readonly CompressedTextureFamily[] {
    const ordered: CompressedTextureFamily[] = [];
    for (const family of ['bc', 'astc', 'etc2'] as const) {
      if (this.supportedCompressedFamilies.has(family)) {
        ordered.push(family);
      }
    }
    return ordered;
  }

  /**
   * Return the family the loader would currently pick (or `null`) for a
   * compressed texture upload, given the active LOD config and device
   * capabilities. Pure helper for HUD display; never mutates state.
   */
  getActiveCompressedTextureFamily(): CompressedTextureFamily | null {
    return resolveCompressedFamily(this.lodConfig, this.supportedCompressedFamilies);
  }

  getDynamicGpuMemoryUsageBytes(): number {
    let meshBytes = 0;
    for (const mesh of this.gpuMeshes) {
      meshBytes += mesh.vertexBufferSize;
      meshBytes += mesh.indexBufferSize;
      meshBytes += MATERIAL_UNIFORM_FLOAT_COUNT * 4;
      meshBytes += TRANSFORM_UNIFORM_FLOAT_COUNT * 4;
    }

    let instancedMeshBytes = 0;
    for (const mesh of this.gpuInstancedMeshes) {
      instancedMeshBytes += mesh.vertexBufferSize;
      instancedMeshBytes += mesh.indexBufferSize;
      instancedMeshBytes += MATERIAL_UNIFORM_FLOAT_COUNT * 4;
      instancedMeshBytes += mesh.instancedMaterialCount * INSTANCED_MATERIAL_RECORD_FLOAT_COUNT * 4;
      instancedMeshBytes += Math.max(1, mesh.instanceCapacity) * INSTANCE_STRIDE_FLOAT_COUNT * 4;
      if (mesh.skinVertexCount > 0) {
        instancedMeshBytes += mesh.skinVertexCount * (SKIN_JOINT_STRIDE_BYTES + SKIN_WEIGHT_STRIDE_BYTES);
      }
    }

    let textureBytes = 0;
    for (const bytes of this.textureMemoryByCacheKey.values()) {
      textureBytes += bytes;
    }
    for (const bytes of this.textureArrayMemoryByCacheKey.values()) {
      textureBytes += bytes;
    }
    for (const entry of this.dynamicTextures.values()) {
      textureBytes += entry.estimatedBytes;
    }

    const dynamicPipelineCount =
      this.externalInstancedPipelineCache.size + this.externalRiggedInstancedPipelineCache.size;
    const dynamicPipelineBytes = dynamicPipelineCount * ESTIMATED_DYNAMIC_PIPELINE_BYTES;

    return meshBytes + instancedMeshBytes + textureBytes + dynamicPipelineBytes;
  }

  private loadTextureArrayFromUrls(urls: string[], format: GPUTextureFormat): Promise<LoadedTexture> {
    const normalizedUrls = urls.filter((url) => url.length > 0);
    if (normalizedUrls.length === 0) {
      return Promise.resolve({ texture: this.whiteTexture.texture, view: this.whiteTextureArrayView });
        this.textureMemoryByCacheKey.clear();
    }
    const cacheKey = `${format}|${normalizedUrls.join('|')}`;
    const cached = this.textureArrayCache.get(cacheKey);
    if (cached) {
      return cached;
        this.textureArrayMemoryByCacheKey.clear();
    }

    const pending = (async (): Promise<LoadedTexture> => {
      const cap = this.lodConfig.enabled ? this.lodConfig.maxTextureSize : 0;
      const bitmaps = await Promise.all(
        normalizedUrls.map(async (url) => {
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error(`Failed to fetch texture array layer: ${url}`);
          }
          const blob = await response.blob();
          const raw = await createImageBitmap(blob);
          return downsampleImageBitmap(raw, cap);
        }),
      );

      const first = bitmaps[0];
      const width = first.width;
      const height = first.height;
      for (const bitmap of bitmaps) {
        if (bitmap.width !== width || bitmap.height !== height) {
          bitmap.close();
          for (const openBitmap of bitmaps) {
            if (openBitmap !== bitmap) {
              openBitmap.close();
            }
          }
          throw new Error('Texture array layers must all have matching dimensions.');
        }
      }

      const texture = this.device.createTexture({
        size: { width, height, depthOrArrayLayers: bitmaps.length },
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });

      for (let layerIndex = 0; layerIndex < bitmaps.length; layerIndex += 1) {
        const image = bitmaps[layerIndex];
        this.device.queue.copyExternalImageToTexture(
          { source: image },
          { texture, origin: { x: 0, y: 0, z: layerIndex } },
          { width, height, depthOrArrayLayers: 1 },
        );
        image.close();
      }

      return {
        texture,
        view: texture.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: bitmaps.length }),
        estimatedBytes: this.estimateTextureBytes(width, height, bitmaps.length, format),
      };
    })();

    void pending.then((loadedTexture) => {
      this.textureArrayMemoryByCacheKey.set(cacheKey, loadedTexture.estimatedBytes ?? 0);
    });
    this.textureArrayCache.set(cacheKey, pending);
    return pending;
  }

  /**
   * Generate a mip chain for `texture` by successively downsampling each level
   * into the next with a linear-filtered fullscreen blit. `texture` must have
   * been created with `RENDER_ATTACHMENT | TEXTURE_BINDING` usage and the full
   * `mipLevelCount`.
   */
  private generateMipmaps(
    texture: GPUTexture,
    mipLevelCount: number,
    format: GPUTextureFormat,
  ): void {
    let pipeline = this.mipmapPipelines.get(format);
    if (!pipeline) {
      const mod = this.device.createShaderModule({ code: MIPMAP_SHADER });
      pipeline = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vsMain' },
        fragment: { module: mod, entryPoint: 'fsMain', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.mipmapPipelines.set(format, pipeline);
    }
    if (!this.mipmapSampler) {
      this.mipmapSampler = this.device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }

    const encoder = this.device.createCommandEncoder();
    for (let level = 1; level < mipLevelCount; level += 1) {
      const srcView = texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
      const dstView = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const bindGroup = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: srcView },
          { binding: 1, resource: this.mipmapSampler },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: dstView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private loadTextureFromUrl(url: string, format: GPUTextureFormat): Promise<LoadedTexture> {
    const cacheKey = `${format}|${url}`;
    const cached = this.textureCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = (async (): Promise<LoadedTexture> => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch texture: ${url}`);
      }
      const blob = await response.blob();
      const rawImage = await createImageBitmap(blob);
      const cap = this.lodConfig.enabled ? this.lodConfig.maxTextureSize : 0;
      const image = await downsampleImageBitmap(rawImage, cap);
      // Full mip chain so minified textures (e.g. distant/curved surfaces) are
      // trilinear/anisotropically filtered instead of aliasing (moiré noise).
      const mipLevelCount = 1 + Math.floor(Math.log2(Math.max(image.width, image.height)));
      const texture = this.device.createTexture({
        size: { width: image.width, height: image.height, depthOrArrayLayers: 1 },
        format,
        mipLevelCount,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.device.queue.copyExternalImageToTexture(
        { source: image },
        { texture },
        { width: image.width, height: image.height, depthOrArrayLayers: 1 },
      );
      if (mipLevelCount > 1) {
        this.generateMipmaps(texture, mipLevelCount, format);
      }
      image.close();
      return {
        texture,
        view: texture.createView(),
        estimatedBytes: this.estimateTextureBytes(image.width, image.height, 1, format),
      };
    })();

    void pending.then((loadedTexture) => {
      this.textureMemoryByCacheKey.set(cacheKey, loadedTexture.estimatedBytes ?? 0);
    });
    this.textureCache.set(cacheKey, pending);
    return pending;
  }

  private computeGeometryBounds(geometry: MeshGeometry): {
    center: [number, number, number];
    extents: [number, number, number];
    radius: number;
  } {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    const stride = VERTEX_STRIDE_BYTES / 4;
    for (let index = 0; index < geometry.vertexCount; index += 1) {
      const offset = index * stride;
      const px = geometry.vertices[offset];
      const py = geometry.vertices[offset + 1];
      const pz = geometry.vertices[offset + 2];
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      minZ = Math.min(minZ, pz);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
      maxZ = Math.max(maxZ, pz);
    }

    const center: [number, number, number] = [
      (minX + maxX) * 0.5,
      (minY + maxY) * 0.5,
      (minZ + maxZ) * 0.5,
    ];

    const extents: [number, number, number] = [
      Math.max(0.0001, (maxX - minX) * 0.5),
      Math.max(0.0001, (maxY - minY) * 0.5),
      Math.max(0.0001, (maxZ - minZ) * 0.5),
    ];

    let radius = 0;
    for (let index = 0; index < geometry.vertexCount; index += 1) {
      const offset = index * stride;
      const dx = geometry.vertices[offset] - center[0];
      const dy = geometry.vertices[offset + 1] - center[1];
      const dz = geometry.vertices[offset + 2] - center[2];
      radius = Math.max(radius, Math.hypot(dx, dy, dz));
    }

    return {
      center,
      extents,
      radius: Math.max(0.0001, radius),
    };
  }

  private computeWorldBoundsCenter(
    worldTransform: Float32Array,
    localCenter: [number, number, number],
  ): [number, number, number] {
    const cx = localCenter[0];
    const cy = localCenter[1];
    const cz = localCenter[2];
    return [
      worldTransform[0] * cx + worldTransform[4] * cy + worldTransform[8] * cz + worldTransform[12],
      worldTransform[1] * cx + worldTransform[5] * cy + worldTransform[9] * cz + worldTransform[13],
      worldTransform[2] * cx + worldTransform[6] * cy + worldTransform[10] * cz + worldTransform[14],
    ];
  }

  private isSphereVisibleInFrustum(
    center: [number, number, number],
    radius: number,
    cameraPosition: [number, number, number],
    cameraForward: [number, number, number],
    cameraRight: [number, number, number],
    cameraUp: [number, number, number],
    tanHalfFovX: number,
    tanHalfFovY: number,
    near: number,
    far: number,
  ): boolean {
    const toCenterX = center[0] - cameraPosition[0];
    const toCenterY = center[1] - cameraPosition[1];
    const toCenterZ = center[2] - cameraPosition[2];

    const depth =
      toCenterX * cameraForward[0] + toCenterY * cameraForward[1] + toCenterZ * cameraForward[2];
    if (depth + radius < near || depth - radius > far) {
      return false;
    }

    const horizontal =
      toCenterX * cameraRight[0] + toCenterY * cameraRight[1] + toCenterZ * cameraRight[2];
    const vertical = toCenterX * cameraUp[0] + toCenterY * cameraUp[1] + toCenterZ * cameraUp[2];

    const horizontalLimit = Math.max(0, depth) * tanHalfFovX + radius;
    const verticalLimit = Math.max(0, depth) * tanHalfFovY + radius;
    if (Math.abs(horizontal) > horizontalLimit) {
      return false;
    }
    if (Math.abs(vertical) > verticalLimit) {
      return false;
    }

    return true;
  }

  private updateInstancedWorldBounds(
    inst: SceneInstancedMesh,
    gpuMesh: GpuInstancedMesh,
    drawSource: SceneInstancedDrawSource,
  ): void {
    if (drawSource.mode === 'gpuExternal') {
      const externalWorldBounds = drawSource.worldBounds;
      if (!externalWorldBounds) {
        gpuMesh.worldBoundsCenter = [0, 0, 0];
        gpuMesh.worldBoundsRadius = 0;
        return;
      }
      gpuMesh.worldBoundsCenter = [
        externalWorldBounds.center[0],
        externalWorldBounds.center[1],
        externalWorldBounds.center[2],
      ];
      gpuMesh.worldBoundsRadius = Math.max(0, externalWorldBounds.radius);
      return;
    }

    const instanceTransforms = inst.instanceTransforms;
    if (instanceTransforms.length === 0) {
      gpuMesh.worldBoundsCenter = [0, 0, 0];
      gpuMesh.worldBoundsRadius = 0;
      return;
    }

    const localCenter = gpuMesh.localBoundsCenter;
    const localRadius = gpuMesh.localBoundsRadius;

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (const transform of instanceTransforms) {
      const worldCenter = this.computeWorldBoundsCenter(transform, localCenter);
      const scaleX = Math.hypot(transform[0], transform[1], transform[2]);
      const scaleY = Math.hypot(transform[4], transform[5], transform[6]);
      const scaleZ = Math.hypot(transform[8], transform[9], transform[10]);
      const worldRadius = localRadius * Math.max(scaleX, scaleY, scaleZ);

      minX = Math.min(minX, worldCenter[0] - worldRadius);
      minY = Math.min(minY, worldCenter[1] - worldRadius);
      minZ = Math.min(minZ, worldCenter[2] - worldRadius);
      maxX = Math.max(maxX, worldCenter[0] + worldRadius);
      maxY = Math.max(maxY, worldCenter[1] + worldRadius);
      maxZ = Math.max(maxZ, worldCenter[2] + worldRadius);
    }

    const worldBoundsCenter: [number, number, number] = [
      (minX + maxX) * 0.5,
      (minY + maxY) * 0.5,
      (minZ + maxZ) * 0.5,
    ];

    let worldBoundsRadius = 0;
    for (const transform of instanceTransforms) {
      const worldCenter = this.computeWorldBoundsCenter(transform, localCenter);
      const scaleX = Math.hypot(transform[0], transform[1], transform[2]);
      const scaleY = Math.hypot(transform[4], transform[5], transform[6]);
      const scaleZ = Math.hypot(transform[8], transform[9], transform[10]);
      const worldRadius = localRadius * Math.max(scaleX, scaleY, scaleZ);
      const dx = worldCenter[0] - worldBoundsCenter[0];
      const dy = worldCenter[1] - worldBoundsCenter[1];
      const dz = worldCenter[2] - worldBoundsCenter[2];
      worldBoundsRadius = Math.max(worldBoundsRadius, Math.hypot(dx, dy, dz) + worldRadius);
    }

    gpuMesh.worldBoundsCenter = worldBoundsCenter;
    gpuMesh.worldBoundsRadius = Math.max(0.0001, worldBoundsRadius);
  }

  private detectShadowReceiverHeight(): number {
    let receiverHeight = Number.POSITIVE_INFINITY;
    for (const mesh of this.gpuMeshes) {
      if (mesh.transparent || !mesh.receivesShadows) {
        continue;
      }
      const m = mesh.worldTransform;
      const scaleX = Math.hypot(m[0], m[1], m[2]);
      const scaleY = Math.hypot(m[4], m[5], m[6]);
      const scaleZ = Math.hypot(m[8], m[9], m[10]);
      const extentX = mesh.boundsExtents[0] * scaleX;
      const extentY = mesh.boundsExtents[1] * scaleY;
      const extentZ = mesh.boundsExtents[2] * scaleZ;
      const isReceiverLike =
        extentY < Math.max(0.06, extentX * 0.06) &&
        extentY < Math.max(0.06, extentZ * 0.06) &&
        Math.max(extentX, extentZ) > 1.5;
      if (!isReceiverLike) {
        continue;
      }
      const cy =
        m[1] * mesh.boundsCenter[0] +
        m[5] * mesh.boundsCenter[1] +
        m[9] * mesh.boundsCenter[2] +
        m[13];
      if (cy < receiverHeight) {
        receiverHeight = cy;
      }
    }
    if (!Number.isFinite(receiverHeight)) {
      return -1000;
    }
    return receiverHeight;
  }

  private detectShadowReceiverBand(): number {
    let bestBand = 0.08;
    for (const mesh of this.gpuMeshes) {
      if (mesh.transparent || !mesh.receivesShadows) {
        continue;
      }
      const m = mesh.worldTransform;
      const scaleX = Math.hypot(m[0], m[1], m[2]);
      const scaleY = Math.hypot(m[4], m[5], m[6]);
      const scaleZ = Math.hypot(m[8], m[9], m[10]);
      const extentX = mesh.boundsExtents[0] * scaleX;
      const extentY = mesh.boundsExtents[1] * scaleY;
      const extentZ = mesh.boundsExtents[2] * scaleZ;
      const isReceiverLike =
        extentY < Math.max(0.06, extentX * 0.06) &&
        extentY < Math.max(0.06, extentZ * 0.06) &&
        Math.max(extentX, extentZ) > 1.5;
      if (!isReceiverLike) {
        continue;
      }
      bestBand = Math.max(0.04, extentY * 0.9 + 0.03);
      break;
    }
    return bestBand;
  }

  private ensureClusterStorageCapacity(requiredRecordU32: number, requiredIndexU32: number): void {
    let changed = false;
    const requiredRecordCapacity = Math.max(2, requiredRecordU32);
    if (requiredRecordCapacity > this.clusterRecordCapacity) {
      this.clusterRecordBuffer.destroy();
      this.clusterRecordBuffer = this.device.createBuffer({
        size: requiredRecordCapacity * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.clusterRecordCapacity = requiredRecordCapacity;
      changed = true;
    }

    const requiredIndexCapacity = Math.max(1, requiredIndexU32);
    if (requiredIndexCapacity > this.clusterLightIndexCapacity) {
      this.clusterLightIndexBuffer.destroy();
      this.clusterLightIndexBuffer = this.device.createBuffer({
        size: requiredIndexCapacity * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.clusterLightIndexCapacity = requiredIndexCapacity;
      changed = true;
    }
    if (changed) {
      this.clusterBufferVersion += 1;
    }
  }

  private buildClusteredLightingData(config: RendererConfig, activeCamera: Camera): {
    valid: boolean;
    uniformData: Float32Array;
    clusterRecords: Uint32Array;
    clusterLightIndices: Uint32Array;
  } {
    const tileSizeX = Math.max(1, Math.floor(config.clustered.tileSizeX));
    const tileSizeY = Math.max(1, Math.floor(config.clustered.tileSizeY));
    const clustersX = Math.max(1, Math.ceil(this.width / tileSizeX));
    const clustersY = Math.max(1, Math.ceil(this.height / tileSizeY));
    const requestedClustersZ = Math.max(1, config.clustered.enabled ? Math.floor(config.clustered.zSlices) : 1);
    const clustersXY = clustersX * clustersY;
    const maxClustersZByBudget = Math.max(1, Math.floor(MAX_SAFE_CLUSTER_COUNT / Math.max(1, clustersXY)));
    const clustersZ = Math.max(1, Math.min(requestedClustersZ, maxClustersZByBudget));
    const maxLightsPerCluster = Math.max(1, Math.floor(config.clustered.maxLightsPerCluster));
    const clusterCount = clustersX * clustersY * clustersZ;
    const nearPlane = Math.max(0.0001, activeCamera.getNear());
    const farPlane = Math.max(nearPlane + 0.0001, activeCamera.getFar());
    const fallbackData = {
      valid: false,
      uniformData: new Float32Array([1, 1, 1, 1, nearPlane, farPlane, 1, 1]),
      clusterRecords: new Uint32Array([0, 0]),
      clusterLightIndices: new Uint32Array([0]),
    };

    if (!Number.isFinite(this.width) || !Number.isFinite(this.height) || this.width <= 0 || this.height <= 0) {
      return fallbackData;
    }
    if (!Number.isFinite(clusterCount) || clusterCount < 1) {
      return fallbackData;
    }
    if (!Number.isFinite(nearPlane) || !Number.isFinite(farPlane) || farPlane <= nearPlane) {
      return fallbackData;
    }

    const tanHalfFovY = Math.tan(activeCamera.getDisplayFovYRadians() * 0.5);
    const tanHalfFovX = tanHalfFovY * Math.max(0.0001, this.width / Math.max(1, this.height));
    const viewMatrix = activeCamera.getViewMatrix();

    const viewSpaceLights: RenderLight[] = [];
    for (const light of this.scenePointLights) {
      const px = viewMatrix[0] * light.position[0] + viewMatrix[4] * light.position[1] + viewMatrix[8] * light.position[2] + viewMatrix[12];
      // Negate Y: assignLightsToClusters maps view-space Y with GL convention
      // (Y-up → high cluster row), but WebGPU's @builtin(position).y is 0 at
      // the top of the framebuffer, so cluster rows must be mirrored.
      const py = -(viewMatrix[1] * light.position[0] + viewMatrix[5] * light.position[1] + viewMatrix[9] * light.position[2] + viewMatrix[13]);
      const pz = viewMatrix[2] * light.position[0] + viewMatrix[6] * light.position[1] + viewMatrix[10] * light.position[2] + viewMatrix[14];
      if (light.type === 'spot') {
        viewSpaceLights.push({
          type: 'spot',
          id: 0,
          position: [px, py, pz],
          direction: [light.direction[0], light.direction[1], light.direction[2]],
          range: light.range,
          innerConeCos: light.spotInnerConeCos,
          outerConeCos: light.spotOuterConeCos,
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          castsShadows: light.castsShadows,
          shadowIndex: -1,
        });
      } else if (light.type === 'area') {
        viewSpaceLights.push({
          type: 'area',
          id: 0,
          position: [px, py, pz],
          direction: [light.direction[0], light.direction[1], light.direction[2]],
          right: [1, 0, 0],
          up: [0, 1, 0],
          size: light.areaSize,
          shape: 'rect',
          range: light.range,
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          castsShadows: light.castsShadows,
          shadowIndex: -1,
        });
      } else {
        viewSpaceLights.push({
          type: 'point',
          id: 0,
          position: [px, py, pz],
          range: light.range,
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          castsShadows: light.castsShadows,
          shadowIndex: -1,
        });
      }
    }

    const grid: ClusterGridInfo = {
      clustersX,
      clustersY,
      clustersZ,
      clusterCount,
      tileSizeX,
      tileSizeY,
    };
    const assignment = assignLightsToClusters({
      grid,
      nearPlane,
      farPlane,
      zPolicy: 'hybrid-log',
      lights: viewSpaceLights,
      tanHalfFovX,
      tanHalfFovY,
    }, this.clusterAssignmentScratch);

    // Cap per-cluster light counts.
    const cappedCounts = new Uint32Array(assignment.counts.length);
    const cappedIndices: number[] = [];
    const cappedOffsets = new Uint32Array(assignment.offsets.length);
    for (let ci = 0; ci < assignment.counts.length; ci += 1) {
      cappedOffsets[ci] = cappedIndices.length;
      const count = Math.min(assignment.counts[ci], maxLightsPerCluster);
      cappedCounts[ci] = count;
      const srcOffset = assignment.offsets[ci];
      for (let li = 0; li < count; li += 1) {
        cappedIndices.push(assignment.lightIndices[srcOffset + li]);
      }
    }

    const clusterRecords = new Uint32Array(Math.max(2, clusterCount * 2));
    for (let ci = 0; ci < clusterCount; ci += 1) {
      const recordBase = ci * 2;
      clusterRecords[recordBase] = cappedOffsets[ci] ?? 0;
      clusterRecords[recordBase + 1] = cappedCounts[ci] ?? 0;
    }

    const clusterLightIndices = new Uint32Array(Math.max(1, cappedIndices.length));
    for (let i = 0; i < cappedIndices.length; i += 1) {
      clusterLightIndices[i] = cappedIndices[i];
    }

    const uniformData = new Float32Array([
      clustersX,
      clustersY,
      clustersZ,
      maxLightsPerCluster,
      nearPlane,
      farPlane,
      tileSizeX,
      tileSizeY,
    ]);

    return {
      valid: true,
      uniformData,
      clusterRecords,
      clusterLightIndices,
    };
  }

  private allocTexture(name: string, format: GPUTextureFormat, width?: number, height?: number): void {
    const old = this.resources.get<TextureHandle>(name);
    if (old) { old.texture.destroy(); }
    const usageBase = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const usage =
      format === 'depth24plus'
        ? usageBase
        : usageBase | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
    const texture = this.device.createTexture({
      size: {
        width: Math.max(1, width ?? this.renderWidth),
        height: Math.max(1, height ?? this.renderHeight),
        depthOrArrayLayers: 1,
      },
      format,
      usage,
    });
    this.resources.set(name, { texture, view: texture.createView(), format } satisfies TextureHandle);
  }

  private req(name: string): TextureHandle { return this.resources.require<TextureHandle>(name); }

  private rebuildBindGroups(): void {
    const hdr = this.req('scene-hdr'); const norm = this.req('scene-normal');
    const mat = this.req('scene-material'); const emissive = this.req('scene-emissive'); const ao = this.req('ao');
    const bloom = this.req('bloom'); const dof = this.req('dof'); const shafts = this.req('light-shafts');
    const motionBlur = this.req('motion-blur');
    const emissiveAccumA = this.req('emissive-accum-a');
    this.skyBindGroup = this.device.createBindGroup({ layout: this.skyPipeline.getBindGroupLayout(0), entries: [{binding:0, resource:{buffer:this.sceneUniformBuffer}}] });
    this.aoBindGroup = this.device.createBindGroup({ layout: this.aoPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:mat.view},{binding:3,resource:norm.view}] });
    const bloomPrefilter = this.req('bloom-prefilter');
    const bloomTemp = this.req('bloom-temp');
    const dofPrefilter = this.req('dof-prefilter');
    const dofTemp = this.req('dof-temp');
    this.bloomPrefilterBindGroup = this.device.createBindGroup({ layout: this.bloomPrefilterPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:hdr.view}] });
    this.bloomBlurHorizontalBindGroup = this.device.createBindGroup({ layout: this.bloomBlurHorizontalPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:bloomPrefilter.view}] });
    // Iteration variant: H pass reads from the previous V output (bloom) so we
    // can ping-pong bloom <-> bloom-temp for a wide, smooth Gaussian without
    // huge per-tap radii.
    this.bloomBlurHorizontalIterBindGroup = this.device.createBindGroup({ layout: this.bloomBlurHorizontalPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:bloom.view}] });
    this.bloomBlurVerticalBindGroup = this.device.createBindGroup({ layout: this.bloomBlurVerticalPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:bloomTemp.view}] });
    this.dofPrefilterBindGroup = this.device.createBindGroup({ layout: this.dofPrefilterPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:hdr.view},{binding:3,resource:mat.view}] });
    this.dofBlurHorizontalBindGroup = this.device.createBindGroup({ layout: this.dofBlurHorizontalPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:dofPrefilter.view}] });
    this.dofBlurVerticalCombineBindGroup = this.device.createBindGroup({ layout: this.dofBlurVerticalCombinePipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:dofTemp.view},{binding:3,resource:hdr.view}] });
    this.motionBlurBindGroup = this.device.createBindGroup({ layout: this.motionBlurPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:dof.view},{binding:3,resource:mat.view}] });
    this.lightShaftsBindGroup = this.device.createBindGroup({ layout: this.lightShaftsPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:emissive.view}] });
    const shaftsTemp = this.req('light-shafts-temp');
    this.lightShaftsBlurHorizontalBindGroup = this.device.createBindGroup({ layout: this.lightShaftsBlurHorizontalPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:shafts.view}] });
    this.lightShaftsBlurVerticalBindGroup = this.device.createBindGroup({ layout: this.lightShaftsBlurVerticalPipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:shaftsTemp.view}] });
    this.compositeBindGroup = this.device.createBindGroup({ layout: this.compositePipeline.getBindGroupLayout(0), entries: [{binding:0,resource:{buffer:this.postUniformBuffer}},{binding:1,resource:this.linearSampler},{binding:2,resource:mat.view},{binding:3,resource:ao.view},{binding:4,resource:bloom.view},{binding:5,resource:dof.view},{binding:6,resource:motionBlur.view},{binding:7,resource:norm.view},{binding:8,resource:shafts.view},{binding:9,resource:emissive.view},{binding:10,resource:emissiveAccumA.view},{binding:11,resource:hdr.view},{binding:12,resource:this.environmentMapView ?? this.whiteTexture.view},{binding:13,resource:this.environmentSampler!}] });
  }

  private createSkyPipeline(): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: this.resolveShaderCode('sky', SKY_SHADER) });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vsMain' },
      fragment: { module: mod, entryPoint: 'fsMain', targets: [{format:'rgba16float'},{format:'rgba16float'},{format:'rgba16float'},{format:'rgba16float'}] },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: 1 },
      primitive: { topology: 'triangle-list' },
    });
  }

  private getSceneFrameGroupForTransparent(pipeline: GPURenderPipeline): GPUBindGroup {
    if (pipeline === this.sceneTransparentPipeline) return this.sceneFrameGroupTransparent!;
    let group = this.sceneFrameGroupTransparentExtras.get(pipeline);
    if (!group) {
      group = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: this.sceneFrameGroupTransparentEntries!,
      });
      this.sceneFrameGroupTransparentExtras.set(pipeline, group);
    }
    return group;
  }

  private getSceneTransparentPipeline(blendMode: SceneBlendMode, alwaysOnTop = false): GPURenderPipeline {
    if (alwaysOnTop) {
      let pipeline = this.sceneTransparentAlwaysOnTopExtras.get(blendMode);
      if (!pipeline) {
        pipeline = this.createScenePipeline(true, blendMode, true);
        this.sceneTransparentAlwaysOnTopExtras.set(blendMode, pipeline);
      }
      return pipeline;
    }
    if (blendMode === 'alpha') return this.sceneTransparentPipeline;
    let pipeline = this.sceneTransparentPipelineExtras.get(blendMode);
    if (!pipeline) {
      pipeline = this.createScenePipeline(true, blendMode);
      this.sceneTransparentPipelineExtras.set(blendMode, pipeline);
    }
    return pipeline;
  }

  private getSceneInstancedTransparentPipeline(blendMode: SceneBlendMode, alwaysOnTop = false): GPURenderPipeline {
    if (alwaysOnTop) {
      let pipeline = this.sceneInstancedTransparentAlwaysOnTopExtras.get(blendMode);
      if (!pipeline) {
        pipeline = this.createSceneInstancedPipeline(true, blendMode, true);
        this.sceneInstancedTransparentAlwaysOnTopExtras.set(blendMode, pipeline);
      }
      return pipeline;
    }
    if (blendMode === 'alpha') return this.sceneInstancedTransparentPipeline;
    let pipeline = this.sceneInstancedTransparentPipelineExtras.get(blendMode);
    if (!pipeline) {
      pipeline = this.createSceneInstancedPipeline(true, blendMode);
      this.sceneInstancedTransparentPipelineExtras.set(blendMode, pipeline);
    }
    return pipeline;
  }

  private getSceneInstancedRiggedTransparentPipeline(blendMode: SceneBlendMode): GPURenderPipeline {
    if (blendMode === 'alpha') return this.sceneInstancedRiggedTransparentPipeline;
    let pipeline = this.sceneInstancedRiggedTransparentPipelineExtras.get(blendMode);
    if (!pipeline) {
      pipeline = this.createSceneInstancedRiggedPipeline(true, blendMode);
      this.sceneInstancedRiggedTransparentPipelineExtras.set(blendMode, pipeline);
    }
    return pipeline;
  }

  private getTransparentMeshBindGroup(mesh: GpuMesh, pipeline: GPURenderPipeline): GPUBindGroup {
    if (pipeline === this.sceneTransparentPipeline) return mesh.transparentMeshBindGroup;
    let cached = mesh.transparentExtraMeshBindGroups.get(pipeline);
    if (!cached) {
      cached = this.createMeshBindGroup(
        pipeline,
        mesh.materialBuffer,
        mesh.transformBuffer,
        mesh.baseColorView,
        mesh.normalView,
        mesh.ormView,
        mesh.aoView,
        mesh.rmView,
        mesh.roughnessView,
        mesh.metallicView,
        mesh.anisotropyView,
        mesh.emissiveView,
      );
      mesh.transparentExtraMeshBindGroups.set(pipeline, cached);
    }
    return cached;
  }

  private getTransparentColorBlend(blendMode: SceneBlendMode): GPUBlendState {
    switch (blendMode) {
      case 'additive':
        return {
          color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        };
      case 'multiply':
        return {
          color: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        };
      case 'alpha':
      default:
        return {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        };
    }
  }

  private createScenePipeline(transparent: boolean, blendMode: SceneBlendMode = 'alpha', alwaysOnTop = false): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: this.resolveShaderCode('scene', SCENE_SHADER) });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod, entryPoint: 'vsMain',
        buffers: [{ arrayStride: VERTEX_STRIDE_BYTES, attributes: [
          {shaderLocation:0, offset:0,  format:'float32x3'},
          {shaderLocation:1, offset:12, format:'float32x3'},
          {shaderLocation:2, offset:24, format:'float32x2'},
          {shaderLocation:3, offset:32, format:'float32x4'},
        ]}],
      },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [
          {
            format: 'rgba16float',
            blend: transparent ? this.getTransparentColorBlend(blendMode) : undefined,
          },
          {
            format: 'rgba16float',
            // Keep transparent shading visually blended in color, but write full
            // normal/transmission data for composite reflection + refraction.
            blend: undefined,
            writeMask: GPUColorWrite.ALL,
          },
          {
            format: 'rgba16float',
            blend: transparent
              ? {
                  color: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                }
              : undefined,
            writeMask: GPUColorWrite.ALL,
          },
          {
            format: 'rgba16float',
            blend: transparent
              ? {
                  color: {
                    // Transparent sky/emissive surfaces should still feed the
                    // emissive buffer even when their color pass is alpha-blended.
                    // Weight contribution by source alpha so texture/material
                    // alpha (e.g. sky cutouts) also gates emissive energy.
                    srcFactor: 'src-alpha',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                }
              : undefined,
            writeMask: GPUColorWrite.ALL,
          },
        ],
      },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: !transparent && !alwaysOnTop,
        depthCompare: alwaysOnTop ? 'always' : 'less',
      },
      multisample: { count: 1 },
      // Keep meshes visible across mixed winding conventions while scene data stabilizes.
      primitive: { topology: 'triangle-list', cullMode: transparent ? 'back' : 'none' },
    });
  }

  private createSceneInstancedPipeline(
    transparent: boolean,
    blendMode: SceneBlendMode = 'alpha',
    alwaysOnTop = false,
  ): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: this.resolveShaderCode('sceneInstanced', SCENE_INSTANCED_SHADER) });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod, entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
              { shaderLocation: 3, offset: 32, format: 'float32x4' },
            ],
          },
          {
            arrayStride: INSTANCE_STRIDE_FLOAT_COUNT * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
              { shaderLocation: 8, offset: 64, format: 'float32x4' },
              { shaderLocation: 9, offset: 80, format: 'float32x4' },
              { shaderLocation: 10, offset: 96, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [
          {
            format: 'rgba16float',
            blend: transparent ? this.getTransparentColorBlend(blendMode) : undefined,
          },
          {
            format: 'rgba16float',
            // Keep transparent shading visually blended in color, but write full
            // normal/transmission data for composite reflection + refraction.
            blend: undefined,
            writeMask: GPUColorWrite.ALL,
          },
          {
            format: 'rgba16float',
            blend: transparent
              ? {
                  color: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                }
              : undefined,
            writeMask: GPUColorWrite.ALL,
          },
          {
            format: 'rgba16float',
            blend: transparent
              ? {
                  color: {
                    srcFactor: 'src-alpha',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                }
              : undefined,
            writeMask: GPUColorWrite.ALL,
          },
        ],
      },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: !transparent && !alwaysOnTop,
        depthCompare: alwaysOnTop ? 'always' : 'less',
      },
      multisample: { count: 1 },
      primitive: { topology: 'triangle-list', cullMode: transparent ? 'back' : 'none' },
    });
  }

  private createSceneInstancedRiggedPipeline(transparent: boolean, blendMode: SceneBlendMode = 'alpha'): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: this.resolveShaderCode('sceneInstanced', SCENE_INSTANCED_SHADER) });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMainRigged',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
              { shaderLocation: 3, offset: 32, format: 'float32x4' },
            ],
          },
          {
            arrayStride: SKIN_JOINT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 13, offset: 0, format: 'uint16x4' }],
          },
          {
            arrayStride: SKIN_WEIGHT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 14, offset: 0, format: 'float32x4' }],
          },
          {
            arrayStride: INSTANCE_STRIDE_FLOAT_COUNT * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
              { shaderLocation: 8, offset: 64, format: 'float32x4' },
              { shaderLocation: 9, offset: 80, format: 'float32x4' },
              { shaderLocation: 10, offset: 96, format: 'float32' },
              { shaderLocation: 11, offset: 0, format: 'float32x4' },
              { shaderLocation: 12, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [
          {
            format: 'rgba16float',
            blend: transparent ? this.getTransparentColorBlend(blendMode) : undefined,
          },
          {
            format: 'rgba16float',
            blend: transparent
              ? {
                  color: {
                    srcFactor: 'src-alpha',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                }
              : undefined,
            writeMask: GPUColorWrite.ALL,
          },
          {
            format: 'rgba16float',
            blend: undefined,
            writeMask: GPUColorWrite.ALL,
          },
          {
            format: 'rgba16float',
            blend: undefined,
            writeMask: GPUColorWrite.ALL,
          },
        ],
      },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: !transparent,
        depthCompare: 'less',
      },
      multisample: { count: 1 },
      primitive: { topology: 'triangle-list', cullMode: transparent ? 'back' : 'none' },
    });
  }

  private createShadowMapPipeline(): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: SHADOW_MAP_SHADER });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: VERTEX_STRIDE_BYTES,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
        }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
    });
  }

  private createShadowMapInstancedPipeline(): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: SHADOW_MAP_INSTANCED_SHADER });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: INSTANCE_STRIDE_FLOAT_COUNT * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
            ],
          },
        ],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
    });
  }

  private createShadowMapInstancedRiggedPipeline(): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: SHADOW_MAP_INSTANCED_SHADER });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMainRigged',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: SKIN_JOINT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 13, offset: 0, format: 'uint16x4' }],
          },
          {
            arrayStride: SKIN_WEIGHT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 14, offset: 0, format: 'float32x4' }],
          },
          {
            arrayStride: INSTANCE_STRIDE_FLOAT_COUNT * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
              { shaderLocation: 11, offset: 0, format: 'float32x4' },
              { shaderLocation: 12, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
    });
  }

  private createShadowMapInstancedExternalPipeline(): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: SHADOW_MAP_INSTANCED_SHADER });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: 64,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
            ],
          },
        ],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
    });
  }

  private createShadowMapInstancedRiggedExternalPipeline(): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code: SHADOW_MAP_INSTANCED_SHADER });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMainRigged',
        buffers: [
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: SKIN_JOINT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 13, offset: 0, format: 'uint16x4' }],
          },
          {
            arrayStride: SKIN_WEIGHT_STRIDE_BYTES,
            attributes: [{ shaderLocation: 14, offset: 0, format: 'float32x4' }],
          },
          {
            arrayStride: 64,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
            ],
          },
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 11, offset: 0, format: 'float32x4' },
              { shaderLocation: 12, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
    });
  }

  private createPostPipeline(code: string, fmt: GPUTextureFormat): GPURenderPipeline {
    const mod = this.device.createShaderModule({ code });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vsMain' },
      fragment: { module: mod, entryPoint: 'fsMain', targets: [{format: fmt}] },
      primitive: { topology: 'triangle-list' },
    });
  }

  private resolveShaderCode(shaderId: WebGpuPostGraphShaderId, fallbackCode: string): string {
    const overrideCode = this.shaderOverrides[shaderId];
    if (typeof overrideCode === 'string' && overrideCode.trim().length > 0) {
      return overrideCode;
    }
    return fallbackCode;
  }

  private executeStages(
    injectionPoint: WebGpuStageInjectionPoint,
    timings: RenderPassTimingResult[],
    context: WebGpuStageContext,
  ): void {
    const stages = this.stageMap.get(injectionPoint);
    if (!stages || stages.length === 0) {
      return;
    }
    for (const stage of stages) {
      if (stage.enabled && !stage.enabled(context.config)) {
        continue;
      }
      const timingName = `stage:${injectionPoint}:${stage.name}`;
      const startTime = performance.now();
      try {
        this.validateStageResourceContracts(stage, stage.reads, 'reads', context.resources);
        stage.execute(context);
        this.validateStageResourceContracts(stage, stage.writes, 'writes', context.resources);
      } catch (error: unknown) {
        if (this.stageFailurePolicy === 'fail-fast') {
          throw error;
        }
        console.warn(`WebGpuPostGraph stage failed (${injectionPoint}/${stage.name}).`, error);
        continue;
      }
      const cpuTimeMs = performance.now() - startTime;
      if (this.stageCpuBudgetMs > 0 && cpuTimeMs > this.stageCpuBudgetMs) {
        console.warn(
          `WebGpuPostGraph stage '${stage.name}' exceeded CPU budget (${cpuTimeMs.toFixed(2)}ms > ${this.stageCpuBudgetMs.toFixed(2)}ms).`,
        );
      }
      timings.push({
        passName: timingName,
        cpuTimeMs,
      });
    }
  }

  private tp(target: RenderPassTimingResult[], name: string, run: () => void): void {
    const s = performance.now(); run(); target.push({ passName: name, cpuTimeMs: performance.now() - s });
  }
}
