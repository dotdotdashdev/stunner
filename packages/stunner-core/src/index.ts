export { Camera, type CameraOptions, type CameraProjection, type CameraPhysicalAperture } from './camera/Camera';
export { KeyboardController } from './camera/KeyboardController';
export { MouseController } from './camera/MouseController';
export { TouchController } from './camera/TouchController';
export { TimelineController, type TimelineKeyframe, type TimelineControllerOptions, type CameraPose, type TimelineInterpolation } from './camera/TimelineController';
export { DollyController, type DollyControllerOptions } from './camera/DollyController';

// Mesh / material / light / scene types — public surface used by addon
// packages such as @stunner/usd to assemble scenes.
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
  type Mat4,
  mat4Identity,
  mat4Translation,
  mat4Scale,
  mat4RotationY,
  mat4RotationX,
} from './renderer/mesh/SceneTypes';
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
  type RenderBackend,
  type RendererEngineOptions,
  type RendererInvalidationReason,
  type RendererInvalidationEvent,
  type RendererFrameHookContext,
  type RendererAfterFrameHookContext,
  type RendererFrameHooks,
} from './renderer/RendererEngine';

export {
  type WebGl2InjectionPoint,
  type WebGl2InjectionContext,
  type WebGl2InjectionStage,
} from './renderer/webgl2/WebGl2DeferredPipeline';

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
  Ocean,
  type OceanOptions,
  createDefaultWaterMaterial,
  type WaterMaterial,
} from './water';

export {
  createRendererConfig,
  type RendererConfig,
  type QualityPreset,
} from './renderer/config/RendererConfig';

export {
  DEBUG_VIEWS,
  WEBGPU_DEBUG_VIEWS,
  WEBGL2_DEBUG_VIEWS,
  getDebugViewsForBackend,
  QUALITY_PRESETS,
  createDefaultRuntimeToggles,
  buildRuntimeRendererConfig,
  type DebugView,
  type RuntimeDebugBackend,
  type WebGpuDebugView,
  type WebGl2DebugView,
  type RuntimeFeatureToggles,
} from './renderer/debug/RuntimeControls';
