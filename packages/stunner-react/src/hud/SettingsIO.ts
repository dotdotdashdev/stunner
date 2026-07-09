import {
  createRendererConfig,
  type AntiAliasingConfig,
  type AmbientOcclusionConfig,
  type BloomConfig,
  type ClusteredConfig,
  type ColorGradingConfig,
  type DepthOfFieldConfig,
  type EmissiveEffectsConfig,
  type EnvironmentConfig,
  type FogConfig,
  type GlobalIlluminationConfig,
  type LightBudgetConfig,
  type MotionBlurConfig,
  type PerformanceConfig,
  type ReflectionsConfig,
  type ShadowConfig,
  type VisibilityConfig,
} from '@dotdotdash/stunner-core/renderer/config/RendererConfig';
import { DEBUG_VIEWS, type DebugView } from '@dotdotdash/stunner-core/renderer/debug/RuntimeControls';

export type SliderBounds = {
  min: number;
  max: number;
  step: number;
};

export type CameraSettings = {
  position?: [number, number, number];
  forward?: [number, number, number];
  /**
   * Vertical field-of-view in degrees. Optional for back-compat with
   * older payloads; missing means "keep whatever the camera already has".
   */
  fovDegrees?: number;
  /**
   * Per-frame easing factor used by the camera's location when chasing
   * the target pose. `1` = snap; `0.333` (default) reaches a third of the
   * gap each 1/60 s. Optional for back-compat.
   */
  positionInterpolationSpeed?: number;
  /**
   * Per-frame easing factor used by the camera's rotation + vertical FOV
   * (its "facing" state) when chasing the target pose. Same semantics as
   * `positionInterpolationSpeed`, tracked independently. Optional for
   * back-compat.
   */
  forwardInterpolationSpeed?: number;
  /**
   * Maximum remaining positional distance before the display pose snaps to the
   * target. `0` disables the threshold. Optional for back-compat.
   */
  positionInterpolationDistanceThreshold?: number;
  /**
   * Maximum remaining forward-state difference before the display pose snaps to
   * the target. `0` disables the threshold. Optional for back-compat.
   */
  forwardInterpolationDistanceThreshold?: number;
  /**
   * When `true`, the host should bypass camera interpolation and snap the
   * displayed pose to the target after applying these values. Used by the
   * HUD's settings-import path so loading an example does not animate the
   * camera in from the previous example's pose.
   */
  snap?: boolean;
};

export type PanelSettings = {
  clustered: ClusteredConfig;
  lights: LightBudgetConfig;
  shadows: ShadowConfig;
  antiAliasing: AntiAliasingConfig;
  ambientOcclusion: AmbientOcclusionConfig;
  bloom: BloomConfig;
  emissiveEffects: EmissiveEffectsConfig;
  reflections: ReflectionsConfig;
  depthOfField: DepthOfFieldConfig;
  colorGrading: ColorGradingConfig;
  motionBlur: MotionBlurConfig;
  fog: FogConfig;
  environment: EnvironmentConfig;
  globalIllumination: GlobalIlluminationConfig;
  visibility: VisibilityConfig;
  performance: PerformanceConfig;
};

export type SettingsPayload = {
  version?: 1;
  debugView?: DebugView;
  panelSettings?: Partial<PanelSettings>;
  sliderBounds?: Record<string, SliderBounds>;
  /**
   * Optional camera pose. Hosts may opt-in by passing
   * `getCurrentCamera`/`onCameraChange` to `RendererHud`.
   */
  camera?: CameraSettings;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const deepMerge = <T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T => {
  const output: Record<string, unknown> = {
    ...base,
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    const baseValue = output[key];
    if (isPlainObject(baseValue) && isPlainObject(value)) {
      output[key] = deepMerge(baseValue, value);
      continue;
    }
    output[key] = value;
  }
  return output as T;
};

const setNestedValue = (target: Record<string, unknown>, path: string[], value: unknown): void => {
  if (path.length === 0) {
    return;
  }
  let current = target;
  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index];
    const existing = current[segment];
    if (isPlainObject(existing)) {
      current = existing;
      continue;
    }
    current[segment] = {};
    current = current[segment] as Record<string, unknown>;
  }
  current[path[path.length - 1]] = value;
};

export const createDefaultPanelSettings = (): PanelSettings => {
  const base = createRendererConfig('high');
  return {
    clustered: {
      ...base.clustered,
    },
    lights: {
      ...base.lights,
    },
    shadows: {
      ...base.shadows,
    },
    antiAliasing: {
      ...base.antiAliasing,
    },
    ambientOcclusion: {
      ...base.ambientOcclusion,
    },
    bloom: {
      ...base.bloom,
    },
    emissiveEffects: {
      ...base.emissiveEffects,
    },
    reflections: {
      ...base.reflections,
    },
    depthOfField: {
      ...base.depthOfField,
    },
    colorGrading: {
      ...base.colorGrading,
    },
    motionBlur: {
      ...base.motionBlur,
    },
    fog: {
      ...base.fog,
    },
    environment: {
      ...base.environment,
    },
    globalIllumination: {
      ...base.globalIllumination,
    },
    visibility: {
      ...base.visibility,
    },
    performance: {
      ...base.performance,
      lod: {
        ...base.performance.lod,
        allowedCompressedFormats: [...base.performance.lod.allowedCompressedFormats],
      },
    },
  };
};

export const createDefaultSettingsPayload = (): Required<SettingsPayload> => {
  return {
    version: 1,
    debugView: 'off',
    panelSettings: createDefaultPanelSettings(),
    sliderBounds: {},
    camera: {
      position: [0, 0, 0],
      forward: [0, 0, -1],
      fovDegrees: 60,
      positionInterpolationSpeed: 0.333,
      forwardInterpolationSpeed: 0.333,
      positionInterpolationDistanceThreshold: 0,
      forwardInterpolationDistanceThreshold: 0,
    },
  };
};

export const applyPanelSettingsPatch = (
  current: PanelSettings,
  patch: Partial<PanelSettings>,
): PanelSettings => {
  return deepMerge(current as unknown as Record<string, unknown>, patch as unknown as Record<string, unknown>) as PanelSettings;
};

export const mergeSettingsPayload = (
  current: Required<SettingsPayload>,
  incoming: SettingsPayload,
): Required<SettingsPayload> => {
  const nextDebugView =
    incoming.debugView && DEBUG_VIEWS.includes(incoming.debugView)
      ? incoming.debugView
      : current.debugView;
  return {
    version: 1,
    debugView: nextDebugView,
    panelSettings: incoming.panelSettings
      ? applyPanelSettingsPatch(current.panelSettings as PanelSettings, incoming.panelSettings)
      : current.panelSettings,
    sliderBounds: incoming.sliderBounds
      ? deepMerge(
        current.sliderBounds as Record<string, unknown>,
        incoming.sliderBounds as Record<string, unknown>,
      ) as Record<string, SliderBounds>
      : current.sliderBounds,
    camera: incoming.camera ?? current.camera,
  };
};

export const parseSettingsPayloadJson = (serialized: string): SettingsPayload => {
  const parsed = JSON.parse(serialized) as unknown;
  if (!isPlainObject(parsed)) {
    return {};
  }
  return parsed as SettingsPayload;
};

export const importSettingsFromObject = (
  current: Required<SettingsPayload>,
  incoming: SettingsPayload,
): Required<SettingsPayload> => {
  return mergeSettingsPayload(current, incoming);
};

export const importSettingsFromJson = (
  current: Required<SettingsPayload>,
  serialized: string,
): Required<SettingsPayload> => {
  return mergeSettingsPayload(current, parseSettingsPayloadJson(serialized));
};

export const exportPanelSettingsPathObject = (path: string[], value: unknown): SettingsPayload => {
  const panelSettings: Record<string, unknown> = {};
  setNestedValue(panelSettings, path, value);
  return {
    panelSettings: panelSettings as Partial<PanelSettings>,
  };
};

export const exportPanelSettingsPathJson = (path: string[], value: unknown, space = 2): string => {
  return JSON.stringify(exportPanelSettingsPathObject(path, value), null, space);
};

export const exportSettingsObject = (settings: Required<SettingsPayload>): Required<SettingsPayload> => {
  return {
    version: 1,
    debugView: settings.debugView,
    panelSettings: settings.panelSettings,
    sliderBounds: settings.sliderBounds,
    camera: settings.camera,
  };
};

export const exportSettingsJson = (settings: Required<SettingsPayload>, space = 2): string => {
  return JSON.stringify(exportSettingsObject(settings), null, space);
};

export const getPanelSettingsAtPath = (panelSettings: PanelSettings, path: string[]): unknown => {
  if (path.length === 0) {
    return panelSettings;
  }
  let current: unknown = panelSettings;
  for (const segment of path) {
    if (!isPlainObject(current) || !(segment in current)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
};
