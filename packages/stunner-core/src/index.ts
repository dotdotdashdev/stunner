export const STUNNER_VERSION = '0.2.7';

export { Camera, type CameraOptions, type CameraProjection, type CameraPhysicalAperture } from './camera/Camera';
export { KeyboardController } from './camera/KeyboardController';
export { MouseController } from './camera/MouseController';
export { TouchController } from './camera/TouchController';
export { TimelineController, type TimelineKeyframe, type TimelineControllerOptions, type CameraPose, type TimelineInterpolation } from './camera/TimelineController';
export { DollyController, type DollyControllerOptions } from './camera/DollyController';

// Mesh / material / light / scene types — public surface used by addon
// packages such as @dotdotdash/stunner-usd to assemble scenes.
export {
  type MeshGeometry,
  type VertexAttribute,
  VERTEX_STRIDE_BYTES,
  VERTEX_ATTRIBUTES,
} from './renderer/mesh/MeshTypes';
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
  type Mat4,
  type DynamicTextureSource,
  type DynamicRenderTargetSource,
  type DynamicCanvasSource,
  type DynamicTextureFormat,
  mat4Identity,
  mat4Translation,
  mat4Scale,
  mat4RotationY,
  mat4RotationX,
} from './renderer/mesh/SceneTypes';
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
