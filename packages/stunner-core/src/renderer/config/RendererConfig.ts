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
export type ReflectionMode = 'none' | 'probe';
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
/**
 * Coarse-grained quality tier for the LOD system. Distinct from the
 * top-level `QualityPreset`; a scene can run on the `high` renderer preset
 * while authoring an aggressive `low` LOD profile (typical for mobile).
 */
export type LodQualityPreset = 'ultra' | 'high' | 'medium' | 'low' | 'very-low';
/**
 * Native compressed texture family. Detected at runtime from
 * `GPUDevice.features`; only families that the device exposes are
 * considered when `preferCompressedTextures` is enabled.
 */
export type CompressedTextureFamily = 'bc' | 'etc2' | 'astc';
/**
 * Maximum texture dimension cap. `0` means "unlimited" (no downsampling).
 */
export type LodMaxTextureSize = 0 | 256 | 512 | 1024 | 2048 | 4096 | 8192;
export type LodMaxAnisotropy = 1 | 2 | 4 | 8 | 16;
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
  /**
   * Multiplier applied to the canvas dimensions to determine the
   * internal render resolution. The scene, lighting, post-processing,
   * and AA stages all run at `canvas * renderScale`; a final upscale
   * stage (Anime4K-inspired Catmull-Rom + adaptive sharpen) blits to
   * the swapchain at the canvas resolution. A value of exactly `1`
   * skips the upscale pass entirely (zero overhead). Values below `1`
   * trade visual sharpness for fillrate; values above `1` super-sample
   * for higher quality at higher cost. Range `[0.25, 1.5]`.
   */
  renderScale: number;
  /**
   * Coarse quality tier. Examples and authored content can branch on this
   * to pick LOD chains, shader complexity, or material variants. The HUD
   * surfaces it as a single dropdown that remaps the other LOD knobs.
   */
  qualityPreset: LodQualityPreset;
  /**
   * Multiplier applied to authored instance counts (grass blades, crowd
   * agents, point-light swarms, flocking particles, …). Examples must
   * read this and clamp to their own MIN/MAX. Range `[0, 1]`.
   */
  instanceDensity: number;
  /**
   * Multiplier on procedural subdivision counts (sphere segments, plane
   * subdivisions, displacement iterations). `1.0` keeps authored detail;
   * `0.5` halves segment counts. Range `[0.25, 1]`.
   */
  tessellationFactor: number;
  /**
   * Multiplier applied to directional cascade far planes and per-light
   * shadow ranges. Tightens or extends the shadow envelope independently
   * of geometric LOD. Range `[0.25, 2]`.
   */
  shadowDistanceMultiplier: number;
  /**
   * Hard cap on individual texture dimensions at upload. `0` disables the
   * cap. Larger inputs are downsampled with a Canvas2D bilinear pass
   * before `device.createTexture`, so VRAM and bandwidth shrink even when
   * the source assets are 4K. Re-applied when the value changes.
   */
  maxTextureSize: LodMaxTextureSize;
  /**
   * Bias added to sampler `lodMinClamp` / mip selection. Positive values
   * encourage lower mips (softer, cheaper); negative values favour higher
   * mips (sharper, shimmer-prone). Range `[-2, +4]`.
   */
  mipLodBias: number;
  /**
   * Anisotropic filtering quality on material samplers. WebGPU exposes
   * `1 | 2 | 4 | 8 | 16`; values >1 require the device to advertise the
   * limit silently (no feature gate is required by the spec but mobile
   * GPUs typically implement only the lower tiers efficiently).
   */
  maxAnisotropy: LodMaxAnisotropy;
  /**
   * When `true`, the texture loader prefers a `.ktx2` sibling URL if one
   * exists, transcoded to a native compressed format that the device
   * supports and that is permitted by `allowedCompressedFormats`. Falls
   * back to RGBA8 silently when no acceptable format is available. The
   * loader never *creates* compressed assets at runtime.
   */
  preferCompressedTextures: boolean;
  /**
   * Whitelist of compressed families the runtime is allowed to use. Empty
   * means "any family the device supports". Ordering is irrelevant; the
   * loader picks the best supported family deterministically.
   */
  allowedCompressedFormats: CompressedTextureFamily[];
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
 * LOD defaults per renderer preset. Mobile builds usually override these
 * with a more aggressive profile via the settings JSON; desktop builds
 * inherit the preset row unchanged. The matrix mirrors the table in
 * `documentation/lod.md`.
 *
 * Holds only the LOD-related sub-fields; `vsync`, `targetFps`, and
 * `renderScale` are filled in by `makePerformanceDefaults`.
 */
type LodDefaultsRow = Omit<PerformanceConfig, 'vsync' | 'targetFps' | 'renderScale'>;
const LOD_DEFAULTS_BY_PRESET: Record<Exclude<QualityPreset, 'custom'>, LodDefaultsRow> = {
  low: {
    qualityPreset: 'very-low',
    instanceDensity: 0.25,
    tessellationFactor: 0.5,
    shadowDistanceMultiplier: 0.5,
    maxTextureSize: 1024,
    mipLodBias: 0.5,
    maxAnisotropy: 2,
    preferCompressedTextures: true,
    allowedCompressedFormats: [],
  },
  medium: {
    qualityPreset: 'medium',
    instanceDensity: 0.5,
    tessellationFactor: 0.75,
    shadowDistanceMultiplier: 0.75,
    maxTextureSize: 2048,
    mipLodBias: 0,
    maxAnisotropy: 4,
    preferCompressedTextures: true,
    allowedCompressedFormats: [],
  },
  high: {
    qualityPreset: 'high',
    instanceDensity: 1.0,
    tessellationFactor: 1.0,
    shadowDistanceMultiplier: 1.0,
    maxTextureSize: 4096,
    mipLodBias: 0,
    maxAnisotropy: 8,
    preferCompressedTextures: true,
    allowedCompressedFormats: [],
  },
  ultra: {
    qualityPreset: 'ultra',
    instanceDensity: 1.0,
    tessellationFactor: 1.0,
    shadowDistanceMultiplier: 1.5,
    maxTextureSize: 0,
    mipLodBias: -0.25,
    maxAnisotropy: 16,
    preferCompressedTextures: true,
    allowedCompressedFormats: [],
  },
};
const RENDER_SCALE_BY_PRESET: Record<Exclude<QualityPreset, 'custom'>, number> = {
  low: 0.75,
  medium: 1.0,
  high: 1.0,
  ultra: 1.0,
};
const makePerformanceDefaults = (preset: Exclude<QualityPreset, 'custom'>): PerformanceConfig => ({
  vsync: true,
  targetFps: 240,
  renderScale: RENDER_SCALE_BY_PRESET[preset],
  ...LOD_DEFAULTS_BY_PRESET[preset],
  allowedCompressedFormats: [],
});
/**
 * Default `PerformanceConfig` exported for the React HUD package's
 * `createDefaultPanelSettings`. Embeds the matching LOD profile so
 * consumers never see an undefined `lod` slot.
 */
export const PERFORMANCE_DEFAULTS: PerformanceConfig = makePerformanceDefaults('high');

/**
 * The cascaded sub-fields a `LodQualityPreset` choice should populate
 * when the user picks a preset in the HUD. Excludes meta-fields the
 * user controls independently of the preset (`qualityPreset` itself
 * and the compression whitelist).
 */
export type LodPresetProfile = Omit<
  LodDefaultsRow,
  'qualityPreset' | 'allowedCompressedFormats'
>;

const stripMeta = (lod: LodDefaultsRow): LodPresetProfile => ({
  instanceDensity: lod.instanceDensity,
  tessellationFactor: lod.tessellationFactor,
  shadowDistanceMultiplier: lod.shadowDistanceMultiplier,
  maxTextureSize: lod.maxTextureSize,
  mipLodBias: lod.mipLodBias,
  maxAnisotropy: lod.maxAnisotropy,
  preferCompressedTextures: lod.preferCompressedTextures,
});

/**
 * Cascade table that maps a `LodQualityPreset` to the set of LOD
 * sub-field values that preset implies. Used by the HUD: when the
 * user changes `qualityPreset`, the dependent sliders snap to the
 * corresponding row so the choice has an immediate, visible effect.
 *
 * `very-low` is derived from `low` with a tighter texture cap and
 * higher mip bias, since `LOD_DEFAULTS_BY_PRESET` is keyed on the
 * renderer's `QualityPreset` and does not have a `very-low` row.
 */
const LOD_PRESET_PROFILES: Record<LodQualityPreset, LodPresetProfile> = {
  ultra: stripMeta(LOD_DEFAULTS_BY_PRESET.ultra),
  high: stripMeta(LOD_DEFAULTS_BY_PRESET.high),
  medium: stripMeta(LOD_DEFAULTS_BY_PRESET.medium),
  low: stripMeta(LOD_DEFAULTS_BY_PRESET.low),
  'very-low': {
    ...stripMeta(LOD_DEFAULTS_BY_PRESET.low),
    instanceDensity: 0.1,
    tessellationFactor: 0.25,
    shadowDistanceMultiplier: 0.25,
    maxTextureSize: 512,
    mipLodBias: 1,
    maxAnisotropy: 1,
  },
};

/**
 * Resolve the profile a `LodQualityPreset` should cascade into the
 * dependent LOD sub-fields. Pure lookup; intended for HUD use when the
 * user picks a new preset.
 */
export const resolveLodPresetProfile = (preset: LodQualityPreset): LodPresetProfile => {
  return { ...LOD_PRESET_PROFILES[preset] };
};

/**
 * Suggested `performance.renderScale` for each LOD quality preset. The
 * HUD applies this when the user picks a new LOD preset so the render
 * scale tracks the preset's intent (very-low → 50% internal resolution
 * with upscale, low → 75%, others → native). Independent of the LOD
 * cascade itself because `renderScale` lives on `PerformanceConfig`,
 * not `LodConfig` (which no longer exists; LOD knobs are inlined on
 * `PerformanceConfig`).
 */
const LOD_PRESET_RENDER_SCALE: Record<LodQualityPreset, number> = {
  ultra: 1.0,
  high: 0.75,
  medium: 0.6,
  low: 0.5,
  'very-low': 0.4,
};

export const resolveRenderScaleForLodPreset = (preset: LodQualityPreset): number => {
  return LOD_PRESET_RENDER_SCALE[preset];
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
    performance: makePerformanceDefaults('low'),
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
    performance: makePerformanceDefaults('medium'),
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
    performance: makePerformanceDefaults('high'),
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
    performance: makePerformanceDefaults('ultra'),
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
