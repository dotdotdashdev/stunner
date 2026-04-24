export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra' | 'custom';
export type ClusterDebugView =
  | 'off'
  | 'clusters'
  | 'lights'
  | 'shadows'
  | 'emissive'
  | 'gbuffer-albedo'
  | 'metallic-buffer'
  | 'roughness-buffer'
  | 'gbuffer-normals'
  | 'gbuffer-depth'
  | 'deferred-lighting'
  | 'ssao-buffer'
  | 'emissive-buffer';
export type ShadowFilter = 'hard' | 'pcf-3x3' | 'pcf-5x5';
export type ShadowTechnique = 'approximate' | 'shadow-map';
export type Tonemapper = 'aces' | 'filmic' | 'reinhard';
export type ClusteredConfig = {
  enabled: boolean;
  debugView: ClusterDebugView;
  tileSizeX: number;
  tileSizeY: number;
  zSlices: number;
  maxLightsPerCluster: number;
};
export type LightBudgetConfig = {
  maxPointLights: number;
  maxSpotLights: number;
  maxDirectionalLights: number;
  maxAreaLights: number;
};
export type ShadowConfig = {
  enabled: boolean;
  directionalTechnique: ShadowTechnique;
  pointTechnique: ShadowTechnique;
  spotTechnique: ShadowTechnique;
  areaTechnique: ShadowTechnique;
  atlasSize: 1024 | 2048 | 4096 | 8192;
  filter: ShadowFilter;
  cascadeCount: 1 | 2 | 3 | 4;
  directionalResolution: 512 | 1024 | 2048 | 4096 | 8192;
  spotResolution: 256 | 512 | 1024 | 2048 | 4096 | 8192;
  pointResolution: 256 | 512 | 1024 | 2048 | 4096 | 8192;
  shadowMapBias: number;
  shadowMapSoftness: number;
  shadowMapStrength: number;
  pointShadowStrength: number;
  pointShadowSoftness: number;
  spotShadowStrength: number;
  spotShadowSoftness: number;
  areaShadowStrength: number;
  areaShadowSoftness: number;
};
export type AmbientOcclusionConfig = {
  enabled: boolean;
  quality: 'low' | 'medium' | 'high';
  sampleCount: number;
  radius: number;
  intensity: number;
};
export type BloomConfig = {
  enabled: boolean;
  threshold: number;
  knee: number;
  intensity: number;
  mipCount: number;
};
export type EmissiveEffectsConfig = {
  enabled: boolean;
  trailLength: number;
  blur: number;
  boost: number;
  lightShafts: LightShaftsConfig;
};
export type DepthOfFieldConfig = {
  enabled: boolean;
  focusDistance: number;
  focusRange: number;
  aperture: number;
  maxCoC: number;
};
export type ColorGradingConfig = {
  enabled: boolean;
  tonemapper: Tonemapper;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
};
export type MotionBlurConfig = {
  enabled: boolean;
  intensity: number;
  shutterAngle: number;
  sampleCount: number;
};
export type LightShaftsConfig = {
  enabled: boolean;
  intensity: number;
  decay: number;
  sampleCount: number;
  threshold: number;
};
export type ScreenSpaceReflectionsConfig = {
  enabled: boolean;
  experimentalEnabled: boolean;
  stage: 0 | 1 | 2;
  quality: 'low' | 'medium' | 'high';
  maxSteps: number;
  maxDistance: number;
  thickness: number;
  stride: number;
  resolve: number;
  roughnessCutoff: number;
};
export type ReflectionMode = 'none' | 'probe' | 'screenSpace';
export type AntiAliasingMode = 'none' | 'fxaa' | 'smaa';
export type AntiAliasingConfig = {
  mode: AntiAliasingMode;
};
export type ProbeReflectionsConfig = {
  enabled: boolean;
  maxProbeCount: number;
  strength: number;
};
export type PlanarReflectionsConfig = {
  enabled: boolean;
  maxPlanarCount: number;
  strength: number;
};
export type ReflectionsConfig = {
  mode: ReflectionMode;
  // Legacy SSR config retained for backward-compatible settings import.
  // Runtime now disables SSR and uses probe/planar reflections only.
  screenSpaceReflections: ScreenSpaceReflectionsConfig;
  probe: ProbeReflectionsConfig;
  planar: PlanarReflectionsConfig;
  edgeFadeStart: number;
  edgeFadeEnd: number;
};
export type FogConfig = {
  enabled: boolean;
  color: [number, number, number];
  startDistance: number;
  endDistance: number;
  density: number;
  heightFalloff: number;
};
export type EnvironmentConfig = {
  skyEnabled: boolean;
  horizonBlendStart: number;
  horizonBlendEnd: number;
  horizonFogInfluence: number;
  groundLift: number;
  skyColorAboveHorizon: [number, number, number];
  skyColorBelowHorizon: [number, number, number];
  horizonFogColor: [number, number, number];
};
export type GlobalIlluminationConfig = {
  keyLightEnabled: boolean;
  keyLightAzimuthDeg: number;
  keyLightElevationDeg: number;
  keyLightSourceVisible: boolean;
  keyLightSourceEmissive: boolean;
  keyLightSourceRadius: number;
  keyLightSourceEdgeSoftness: number;
  keyLightIntensity: number;
  keyLightColor: [number, number, number];
  fillLightStrength: number;
  ambientStrength: number;
  environmentSpecularStrength: number;
  shadowMinVisibility: number;
};
export type VisibilityConfig = {
  frustumCullingEnabled: boolean;
  frustumCullingPadding: number;
};
export type PerformanceConfig = {
  /**
   * When `true` the renderer schedules each frame via `requestAnimationFrame`,
   * which is intrinsically aligned to the display's vertical-sync interval.
   * When `false` the engine schedules frames as fast as the runtime allows
   * (using a `MessageChannel`-based microtask hop) so the only ceiling is
   * `targetFps`. Disabling vsync increases CPU/GPU load and can introduce
   * tearing; it is primarily useful for performance benchmarking.
   */
  vsync: boolean;
  /**
   * Upper bound on rendered frames per second. Frames that arrive sooner
   * than `1000 / targetFps` after the previous render are skipped (the
   * loop reschedules itself without recording the frame, so animation,
   * camera interpolation, and simulation see the larger combined delta on
   * the next render). Range `[5, 240]`.
   */
  targetFps: number;
};
export type RendererConfig = {
  preset: QualityPreset;
  clustered: ClusteredConfig;
  lights: LightBudgetConfig;
  shadows: ShadowConfig;
  ambientOcclusion: AmbientOcclusionConfig;
  bloom: BloomConfig;
  emissiveEffects: EmissiveEffectsConfig;
  depthOfField: DepthOfFieldConfig;
  colorGrading: ColorGradingConfig;
  motionBlur: MotionBlurConfig;
  reflections: ReflectionsConfig;
  antiAliasing: AntiAliasingConfig;
  fog: FogConfig;
  environment: EnvironmentConfig;
  globalIllumination: GlobalIlluminationConfig;
  visibility: VisibilityConfig;
  performance: PerformanceConfig;
};
type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};
const SHADOW_TUNING_DEFAULTS: Pick<
  ShadowConfig,
  | 'shadowMapBias'
  | 'shadowMapSoftness'
  | 'shadowMapStrength'
  | 'pointShadowStrength'
  | 'pointShadowSoftness'
  | 'spotShadowStrength'
  | 'spotShadowSoftness'
  | 'areaShadowStrength'
  | 'areaShadowSoftness'
> = {
  shadowMapBias: 0.0015,
  shadowMapSoftness: 1.5,
  shadowMapStrength: 0.85,
  pointShadowStrength: 1.0,
  pointShadowSoftness: 0.7,
  spotShadowStrength: 1.0,
  spotShadowSoftness: 0.7,
  areaShadowStrength: 1.0,
  areaShadowSoftness: 0.7,
};

/**
 * Performance defaults are identical across presets: vsync on (browser
 * standard rAF cadence) and a soft cap of 240 FPS that exceeds every
 * common display refresh, so the cap is effectively transparent unless
 * a user dials it down to throttle work intentionally.
 */
const PERFORMANCE_DEFAULTS: PerformanceConfig = {
  vsync: true,
  targetFps: 240,
};

const ARTISTIC_BASE_CONFIG: Pick<
  RendererConfig,
  | 'bloom'
  | 'emissiveEffects'
  | 'depthOfField'
  | 'colorGrading'
  | 'motionBlur'
  | 'reflections'
  | 'antiAliasing'
  | 'fog'
  | 'environment'
> = {
  bloom: {
    enabled: true,
    threshold: 2.2,
    knee: 0.5,
    intensity: 0.28,
    mipCount: 6,
  },
  emissiveEffects: {
    enabled: false,
    trailLength: 0.82,
    blur: 1.2,
    boost: 1,
    lightShafts: {
      enabled: false,
      intensity: 0.82,
      decay: 1.15,
      sampleCount: 48,
      threshold: 1.0,
    },
  },
  depthOfField: {
    enabled: true,
    focusDistance: 9,
    focusRange: 4,
    aperture: 2.2,
    maxCoC: 12,
  },
  colorGrading: {
    enabled: true,
    tonemapper: 'aces',
    exposure: 0.83,
    contrast: 1.03,
    saturation: 1.4,
    temperature: 1.25,
    tint: 0,
  },
  motionBlur: {
    enabled: true,
    intensity: 0.42,
    shutterAngle: 150,
    sampleCount: 10,
  },
  reflections: {
    mode: 'probe',
    screenSpaceReflections: {
      enabled: false,
      experimentalEnabled: false,
      stage: 0,
      quality: 'high',
      maxSteps: 14,
      maxDistance: 0.3,
      thickness: 0.026,
      stride: 1.4,
      resolve: 0.56,
      roughnessCutoff: 0.58,
    },
    probe: {
      enabled: true,
      maxProbeCount: 4,
      strength: 1.0,
    },
    planar: {
      enabled: true,
      maxPlanarCount: 2,
      strength: 1.0,
    },
    edgeFadeStart: 0.05,
    edgeFadeEnd: 0.2,
  },
  antiAliasing: {
    mode: 'fxaa',
  },
  fog: {
    enabled: true,
    color: [0.08, 0.12, 0.14],
    startDistance: 8,
    endDistance: 30,
    density: 0.06,
    heightFalloff: 0.531,
  },
  environment: {
    skyEnabled: true,
    horizonBlendStart: -0.14,
    horizonBlendEnd: 0.09,
    horizonFogInfluence: 0.18,
    groundLift: 0.012,
    skyColorAboveHorizon: [0.12, 0.18, 0.28],
    skyColorBelowHorizon: [0.03, 0.05, 0.09],
    horizonFogColor: [0.08, 0.12, 0.14],
  },
};

const PRESET_CONFIGS: Record<Exclude<QualityPreset, 'custom'>, RendererConfig> = {
  low: {
    preset: 'low',
    clustered: {
      enabled: true,
      debugView: 'off',
      tileSizeX: 32,
      tileSizeY: 32,
      zSlices: 16,
      maxLightsPerCluster: 64,
    },
    lights: {
      maxPointLights: 128,
      maxSpotLights: 64,
      maxDirectionalLights: 2,
      maxAreaLights: 8,
    },
    shadows: {
      enabled: true,
      directionalTechnique: 'shadow-map',
      pointTechnique: 'shadow-map',
      spotTechnique: 'shadow-map',
      areaTechnique: 'shadow-map',
      atlasSize: 1024,
      filter: 'hard',
      cascadeCount: 2,
      directionalResolution: 1024,
      spotResolution: 512,
      pointResolution: 256,
      ...SHADOW_TUNING_DEFAULTS,
    },
    ambientOcclusion: {
      enabled: false,
      quality: 'low',
      sampleCount: 8,
      radius: 0.6,
      intensity: 0.5,
    },
    bloom: { ...ARTISTIC_BASE_CONFIG.bloom },
    emissiveEffects: { ...ARTISTIC_BASE_CONFIG.emissiveEffects },
    depthOfField: { ...ARTISTIC_BASE_CONFIG.depthOfField },
    colorGrading: { ...ARTISTIC_BASE_CONFIG.colorGrading },
    motionBlur: { ...ARTISTIC_BASE_CONFIG.motionBlur },
    reflections: { ...ARTISTIC_BASE_CONFIG.reflections },
    antiAliasing: { ...ARTISTIC_BASE_CONFIG.antiAliasing },
    fog: { ...ARTISTIC_BASE_CONFIG.fog },
    environment: { ...ARTISTIC_BASE_CONFIG.environment },
    globalIllumination: {
      keyLightEnabled: true,
      keyLightAzimuthDeg: 150,
      keyLightElevationDeg: 55,
      keyLightSourceVisible: true,
      keyLightSourceEmissive: true,
      keyLightSourceRadius: 1,
      keyLightSourceEdgeSoftness: 0.6,
      keyLightIntensity: 1,
      keyLightColor: [1.0, 0.98, 0.95],
      fillLightStrength: 1,
      ambientStrength: 1,
      environmentSpecularStrength: 1,
      shadowMinVisibility: 0.2,
    },
    visibility: {
      frustumCullingEnabled: false,
      frustumCullingPadding: 1.12,
    },
    performance: { ...PERFORMANCE_DEFAULTS },
  },
  medium: {
    preset: 'medium',
    clustered: {
      enabled: true,
      debugView: 'off',
      tileSizeX: 32,
      tileSizeY: 32,
      zSlices: 24,
      maxLightsPerCluster: 96,
    },
    lights: {
      maxPointLights: 256,
      maxSpotLights: 128,
      maxDirectionalLights: 3,
      maxAreaLights: 16,
    },
    shadows: {
      enabled: true,
      directionalTechnique: 'shadow-map',
      pointTechnique: 'shadow-map',
      spotTechnique: 'shadow-map',
      areaTechnique: 'shadow-map',
      atlasSize: 2048,
      filter: 'pcf-3x3',
      cascadeCount: 3,
      directionalResolution: 2048,
      spotResolution: 1024,
      pointResolution: 512,
      ...SHADOW_TUNING_DEFAULTS,
    },
    ambientOcclusion: {
      enabled: true,
      quality: 'medium',
      sampleCount: 12,
      radius: 0.8,
      intensity: 0.7,
    },
    bloom: { ...ARTISTIC_BASE_CONFIG.bloom },
    emissiveEffects: { ...ARTISTIC_BASE_CONFIG.emissiveEffects },
    depthOfField: { ...ARTISTIC_BASE_CONFIG.depthOfField },
    colorGrading: { ...ARTISTIC_BASE_CONFIG.colorGrading },
    motionBlur: { ...ARTISTIC_BASE_CONFIG.motionBlur },
    reflections: { ...ARTISTIC_BASE_CONFIG.reflections },
    antiAliasing: { ...ARTISTIC_BASE_CONFIG.antiAliasing },
    fog: { ...ARTISTIC_BASE_CONFIG.fog },
    environment: { ...ARTISTIC_BASE_CONFIG.environment },
    globalIllumination: {
      keyLightEnabled: true,
      keyLightAzimuthDeg: 150,
      keyLightElevationDeg: 55,
      keyLightSourceVisible: true,
      keyLightSourceEmissive: true,
      keyLightSourceRadius: 1,
      keyLightSourceEdgeSoftness: 0.6,
      keyLightIntensity: 1,
      keyLightColor: [1.0, 0.98, 0.95],
      fillLightStrength: 1,
      ambientStrength: 1,
      environmentSpecularStrength: 1,
      shadowMinVisibility: 0.2,
    },
    visibility: {
      frustumCullingEnabled: false,
      frustumCullingPadding: 1.12,
    },
    performance: { ...PERFORMANCE_DEFAULTS },
  },
  high: {
    preset: 'high',
    clustered: {
      enabled: true,
      debugView: 'off',
      tileSizeX: 16,
      tileSizeY: 16,
      zSlices: 32,
      maxLightsPerCluster: 160,
    },
    lights: {
      maxPointLights: 512,
      maxSpotLights: 256,
      maxDirectionalLights: 4,
      maxAreaLights: 32,
    },
    shadows: {
      enabled: true,
      directionalTechnique: 'shadow-map',
      pointTechnique: 'shadow-map',
      spotTechnique: 'shadow-map',
      areaTechnique: 'shadow-map',
      atlasSize: 4096,
      filter: 'pcf-5x5',
      cascadeCount: 4,
      directionalResolution: 4096,
      spotResolution: 2048,
      pointResolution: 1024,
      ...SHADOW_TUNING_DEFAULTS,
    },
    ambientOcclusion: {
      enabled: true,
      quality: 'high',
      sampleCount: 16,
      radius: 1,
      intensity: 0.85,
    },
    bloom: { ...ARTISTIC_BASE_CONFIG.bloom },
    emissiveEffects: { ...ARTISTIC_BASE_CONFIG.emissiveEffects },
    depthOfField: { ...ARTISTIC_BASE_CONFIG.depthOfField },
    colorGrading: { ...ARTISTIC_BASE_CONFIG.colorGrading },
    motionBlur: { ...ARTISTIC_BASE_CONFIG.motionBlur },
    reflections: { ...ARTISTIC_BASE_CONFIG.reflections },
    antiAliasing: { ...ARTISTIC_BASE_CONFIG.antiAliasing },
    fog: { ...ARTISTIC_BASE_CONFIG.fog },
    environment: { ...ARTISTIC_BASE_CONFIG.environment },
    globalIllumination: {
      keyLightEnabled: true,
      keyLightAzimuthDeg: 150,
      keyLightElevationDeg: 55,
      keyLightSourceVisible: true,
      keyLightSourceEmissive: true,
      keyLightSourceRadius: 1,
      keyLightSourceEdgeSoftness: 0.6,
      keyLightIntensity: 1,
      keyLightColor: [1.0, 0.98, 0.95],
      fillLightStrength: 1,
      ambientStrength: 1,
      environmentSpecularStrength: 1,
      shadowMinVisibility: 0.2,
    },
    visibility: {
      frustumCullingEnabled: false,
      frustumCullingPadding: 1.12,
    },
    performance: { ...PERFORMANCE_DEFAULTS },
  },
  ultra: {
    preset: 'ultra',
    clustered: {
      enabled: true,
      debugView: 'off',
      tileSizeX: 16,
      tileSizeY: 16,
      zSlices: 40,
      maxLightsPerCluster: 256,
    },
    lights: {
      maxPointLights: 1024,
      maxSpotLights: 512,
      maxDirectionalLights: 4,
      maxAreaLights: 64,
    },
    shadows: {
      enabled: true,
      directionalTechnique: 'shadow-map',
      pointTechnique: 'shadow-map',
      spotTechnique: 'shadow-map',
      areaTechnique: 'shadow-map',
      atlasSize: 8192,
      filter: 'pcf-5x5',
      cascadeCount: 4,
      directionalResolution: 4096,
      spotResolution: 2048,
      pointResolution: 2048,
      ...SHADOW_TUNING_DEFAULTS,
    },
    ambientOcclusion: {
      enabled: true,
      quality: 'high',
      sampleCount: 24,
      radius: 1.2,
      intensity: 1,
    },
    bloom: { ...ARTISTIC_BASE_CONFIG.bloom },
    emissiveEffects: { ...ARTISTIC_BASE_CONFIG.emissiveEffects },
    depthOfField: { ...ARTISTIC_BASE_CONFIG.depthOfField },
    colorGrading: { ...ARTISTIC_BASE_CONFIG.colorGrading },
    motionBlur: { ...ARTISTIC_BASE_CONFIG.motionBlur },
    reflections: { ...ARTISTIC_BASE_CONFIG.reflections },
    antiAliasing: { ...ARTISTIC_BASE_CONFIG.antiAliasing },
    fog: { ...ARTISTIC_BASE_CONFIG.fog },
    environment: { ...ARTISTIC_BASE_CONFIG.environment },
    globalIllumination: {
      keyLightEnabled: true,
      keyLightAzimuthDeg: 150,
      keyLightElevationDeg: 55,
      keyLightSourceVisible: true,
      keyLightSourceEmissive: true,
      keyLightSourceRadius: 1,
      keyLightSourceEdgeSoftness: 0.6,
      keyLightIntensity: 1,
      keyLightColor: [1.0, 0.98, 0.95],
      fillLightStrength: 1,
      ambientStrength: 1,
      environmentSpecularStrength: 1,
      shadowMinVisibility: 0.2,
    },
    visibility: {
      frustumCullingEnabled: false,
      frustumCullingPadding: 1.12,
    },
    performance: { ...PERFORMANCE_DEFAULTS },
  },
};
const deepMerge = <T>(base: T, patch: DeepPartial<T>): T => {
  if (Array.isArray(base)) {
    return (patch as T) ?? base;
  }
  if (typeof base !== 'object' || base === null) {
    return (patch as T) ?? base;
  }
  const output: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    const baseValue = output[key];
    if (
      typeof baseValue === 'object' &&
      baseValue !== null &&
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value)
    ) {
      output[key] = deepMerge(baseValue, value);
      continue;
    }
    output[key] = value;
  }
  return output as T;
};

export const createRendererConfig = (
  preset: QualityPreset,
  overrides: DeepPartial<RendererConfig> = {},
): RendererConfig => {
  const basePreset = preset === 'custom' ? PRESET_CONFIGS.high : PRESET_CONFIGS[preset];
  const merged = deepMerge(basePreset, overrides);
  return {
    ...merged,
    preset,
  };
};
