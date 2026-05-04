import {
  createRendererConfig,
  type QualityPreset,
  type RendererConfig,
} from '../config/RendererConfig';
export type DebugView =
  | 'off'
  | 'bloom'
  | 'clusters'
  | 'deferred-lighting'
  | 'emissive'
  | 'emissive-trails'
  | 'gbuffer-depth'
  | 'gbuffer-normals'
  | 'light-shafts'
  | 'lights'
  | 'metallic'
  | 'reflection'
  | 'roughness'
  | 'shadows'
  | 'ssao';
export type RuntimeFeatureToggles = {
  shadows: boolean;
  ambientOcclusion: boolean;
  bloom: boolean;
  depthOfField: boolean;
  colorGrading: boolean;
  motionBlur: boolean;
  reflections: boolean;
  fog: boolean;
  frustumCulling: boolean;
};
export const QUALITY_PRESETS: QualityPreset[] = ['low', 'medium', 'high', 'ultra', 'custom'];
export const DEBUG_VIEWS: DebugView[] = [
  'off',
  'bloom',
  'clusters',
  'deferred-lighting',
  'emissive',
  'emissive-trails',
  'gbuffer-depth',
  'gbuffer-normals',
  'light-shafts',
  'lights',
  'metallic',
  'reflection',
  'roughness',
  'shadows',
  'ssao',
];

export const createDefaultRuntimeToggles = (): RuntimeFeatureToggles => {
  return {
    shadows: true,
    ambientOcclusion: true,
    bloom: true,
    depthOfField: true,
    colorGrading: true,
    motionBlur: true,
    reflections: true,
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
      mode: toggles.reflections ? 'probe' : 'none',
    },
    fog: {
      enabled: toggles.fog,
    },
    visibility: {
      frustumCullingEnabled: toggles.frustumCulling,
    },
  });
};
