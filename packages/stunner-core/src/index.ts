
export const STUNNER_VERSION = '0.4.2';

export { Camera, type CameraOptions, type CameraProjection, type CameraPhysicalAperture } from './camera/Camera';
export { KeyboardController } from './camera/KeyboardController';
export { MouseController } from './camera/MouseController';
export { TouchController } from './camera/TouchController';
export { TimelineController, type TimelineKeyframe, type TimelineControllerOptions, type CameraPose, type TimelineInterpolation } from './camera/TimelineController';
export { DollyController, type DollyControllerOptions } from './camera/DollyController';

export {
  type MeshGeometry,
  type VertexAttribute,
  VERTEX_STRIDE_BYTES,
  VERTEX_ATTRIBUTES,
} from './renderer/mesh/MeshTypes';
export {
  createBox,
  createCapsule,
  createCircle,
  createCone,
  createCylinder,
  createDome,
  createPlane,
  createSphere,
  createTorus,
  type BoxOptions,
  type CapsuleOptions,
  type CircleOptions,
  type ConeOptions,
  type CylinderOptions,
  type DomeOptions,
  type PlaneOptions,
  type SphereOptions,
  type TorusOptions,
} from './renderer/mesh/MeshFactory';
export {
  type PbrMaterial,
  type Vec2 as MaterialVec2,
  type Vec3 as MaterialVec3,
  type Vec4 as MaterialVec4,
  type TextureSlot,
  type TextureTransform,
  type TextureSampler,
  type VertexColorMode,
  createDefaultMaterial,
} from './renderer/mesh/MaterialTypes';
export {
  type RenderScene,
  type SceneMeshInstance,
  type SceneInstancedMesh,
  type SceneNode,
  type SceneEnvironment,
  type LodChainEntry,
  type DynamicTextureSource,
  type DynamicRenderTargetSource,
  type DynamicCanvasSource,
  type DynamicTextureFormat,
} from './renderer/mesh/SceneTypes';
export {
  clamp01,
  hash,
  lerp,
} from './math/Math';
export {
  mat4Identity,
  mat4Translation,
  mat4Scale,
  mat4RotationY,
  mat4RotationX,
  mat4RotationZ,
  mat4Multiply,
  multiplyMat4,
  rotateVec3ByMat4,
  transformPointMat4,
  type Mat4,
} from './math/Matrix';
export {
  normalize,
  dot,
  cross, 
  scale,
  add,
  subtract,
  type Vec3,
} from './math/Vector';
export {
  type Ray3,
} from './math/Ray';
export {
  selectLod,
  computeFadeAlpha,
  LOD_FADE_CULL_EPSILON,
} from './renderer/mesh/LodSelection';
export {
  type RenderLight,
  type BaseLight,
  type PointLight,
  type SpotLight,
  type DirectionalLight,
  type AreaLight,
  type AreaLightShape,
  type DomeLight,
} from './renderer/lights/LightTypes';

export {
  RendererEngine,
  type RendererEngineOptions,
  type RendererInvalidationReason,
  type RendererInvalidationEvent,
  type RendererFrameHookContext,
  type RendererAfterFrameHookContext,
  type RendererFrameHooks,
} from './renderer/RendererEngine';

export {
  createSkySphere,
  type SkySphereOptions,
  type SkyTint,
  SkyBillboard,
  type SkyBillboardOptions,
  type SkyBillboardBlendMode,
} from './sky';

export {
  createTerrain,
  type TerrainOptions,
  type TerrainResult,
} from './terrain';

export {
  FluidSurface,
  type FluidSurfaceOptions,
  createDefaultFluidMaterial,
  type FluidMaterial,
} from './fluid';

export {
  createRendererConfig,
  resolveLodPresetProfile,
  type RendererConfig,
  type QualityPreset,
  type PerformanceConfig,
  type LodConfig,
  type LodPresetProfile,
  type LodQualityPreset,
  type LodMaxTextureSize,
  type LodMaxAnisotropy,
  type CompressedTextureFamily,
} from './renderer/config/RendererConfig';

export {
  DEBUG_VIEWS,
  QUALITY_PRESETS,
  createDefaultRuntimeToggles,
  buildRuntimeRendererConfig,
  type DebugView,
  type RuntimeFeatureToggles,
} from './renderer/debug/RuntimeControls';

export { TextureCanvas, type TextureCanvasOptions } from './texture/TextureCanvas';
export {
  createDynamicTextureMaterial,
  type DynamicTextureMaterialOptions,
} from './texture/DynamicTextureMaterial';
