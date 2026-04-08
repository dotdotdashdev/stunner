import {
  createRendererConfig,
  type QualityPreset,
  type RendererConfig,
} from '../config/RendererConfig';
export type RuntimeDebugBackend = 'webgpu' | 'webgl2';
export type WebGpuDebugView = 'off' | 'clusters' | 'lights' | 'shadows' | 'emissive';
export type WebGl2DebugView =
  | 'off'
  | 'gbuffer-albedo'
  | 'gbuffer-normals'
  | 'gbuffer-depth'
  | 'deferred-lighting'
  | 'ssao-buffer'
  | 'emissive-buffer';
export type DebugView = WebGpuDebugView | WebGl2DebugView;
export type RuntimeFeatureToggles = {
  shadows: boolean;
  ambientOcclusion: boolean;
  bloom: boolean;
  depthOfField: boolean;
  colorGrading: boolean;
  motionBlur: boolean;
  screenSpaceReflections: boolean;
  fog: boolean;
  frustumCulling: boolean;
};
export const QUALITY_PRESETS: QualityPreset[] = ['low', 'medium', 'high', 'ultra', 'custom'];
export const WEBGPU_DEBUG_VIEWS: WebGpuDebugView[] = ['off', 'clusters', 'lights', 'shadows', 'emissive'];
export const WEBGL2_DEBUG_VIEWS: WebGl2DebugView[] = [
  'off',
  'gbuffer-albedo',
  'gbuffer-normals',
  'gbuffer-depth',
  'deferred-lighting',
  'ssao-buffer',
  'emissive-buffer',
];
export const DEBUG_VIEWS: DebugView[] = [...new Set<DebugView>([...WEBGPU_DEBUG_VIEWS, ...WEBGL2_DEBUG_VIEWS])];

export const getDebugViewsForBackend = (backend: RuntimeDebugBackend): DebugView[] => {
  return backend === 'webgl2' ? WEBGL2_DEBUG_VIEWS : WEBGPU_DEBUG_VIEWS;
};
export const createDefaultRuntimeToggles = (): RuntimeFeatureToggles => {
  return {
    shadows: true,
    ambientOcclusion: true,
    bloom: true,
    depthOfField: true,
    colorGrading: true,
    motionBlur: true,
    screenSpaceReflections: true,
    fog: true,
    frustumCulling: false,
  };
};
export const buildRuntimeRendererConfig = (
  preset: QualityPreset,
  debugView: DebugView,
  toggles: RuntimeFeatureToggles,
  keyLightAzimuthDeg = 150,
  keyLightElevationDeg = 55,
): RendererConfig => {
  return createRendererConfig(preset, {
    clustered: {
      debugView,
    },
    shadows: {
      enabled: toggles.shadows,
    },
    globalIllumination: {
      keyLightAzimuthDeg,
      keyLightElevationDeg,
    },
    ambientOcclusion: {
      enabled: toggles.ambientOcclusion,
    },
    bloom: {
      enabled: toggles.bloom,
    },
    depthOfField: {
      enabled: toggles.depthOfField,
    },
    colorGrading: {
      enabled: toggles.colorGrading,
    },
    motionBlur: {
      enabled: toggles.motionBlur,
    },
    reflections: {
      mode: toggles.screenSpaceReflections ? 'screenSpace' : 'none',
      screenSpaceReflections: {
        enabled: toggles.screenSpaceReflections,
        experimentalEnabled: toggles.screenSpaceReflections,
        stage: toggles.screenSpaceReflections ? 2 : 0,
      },
    },
    fog: {
      enabled: toggles.fog,
    },
    visibility: {
      frustumCullingEnabled: toggles.frustumCulling,
    },
  });
};
