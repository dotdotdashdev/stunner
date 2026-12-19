import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './RendererHud.css';
import {
  DEBUG_VIEWS,
  type DebugView,
} from '@dotdotdash/stunner-core/renderer/debug/RuntimeControls';
import {
  createRendererConfig,
  resolveLodPresetProfile,
  type AntiAliasingConfig,
  type AmbientOcclusionConfig,
  type CompressedTextureFamily,
  type LodMaxAnisotropy,
  type LodMaxTextureSize,
  type LodQualityPreset,
  type ReflectionMode,
  type RendererConfig,
  type ShadowConfig,
  type ShadowFilter,
  type ShadowTechnique,
  type Tonemapper,
} from '@dotdotdash/stunner-core/renderer/config/RendererConfig';
import {
  createDefaultPanelSettings,
  exportPanelSettingsPathObject,
  parseSettingsPayloadJson,
  type CameraSettings,
  type PanelSettings,
  type SettingsPayload,
  type SliderBounds,
} from './SettingsIO';

export type CameraTelemetry = {
  location: [number, number, number];
  forward: [number, number, number];
  /** Vertical field-of-view in degrees. */
  fovDegrees: number;
  /** Per-frame interpolation factor for location (`1` = snap, `0.333` = default ease). */
  positionInterpolationSpeed: number;
  /** Per-frame interpolation factor for rotation + vertical FOV (`1` = snap, `0.333` = default ease). */
  forwardInterpolationSpeed: number;
  /** Maximum remaining positional distance before the display pose snaps to the target. */
  positionInterpolationDistanceThreshold: number;
  /** Maximum remaining forward-state difference before the display pose snaps to the target. */
  forwardInterpolationDistanceThreshold: number;
};

export type PerformanceTelemetry = {
  /**
   * Tick rate — how often `requestAnimationFrame` fires. Tracks the
   * display refresh rate when the renderer is keeping up.
   */
  fps: number;
  /**
   * Effective presented frame rate. Derived from the larger of the rAF
   * interval and the GPU completion time, so when the GPU falls behind
   * (back-pressure, thermal throttling) this drops below `fps` even though
   * rAF is still firing at the panel cadence.
   */
  presentedFps: number;
  frameIntervalMs: number;
  frameTimeMs: number;
  /** GPU wall time per frame from `queue.onSubmittedWorkDone()` (ms). `0` until the first probe resolves. */
  gpuFrameTimeMs: number;
  cpuUsagePercent: number | null;
  cpuMemoryMb: number | null;
  gpuUsagePercent: number | null;
  gpuMemoryMb: number | null;
  canvasWidthPx: number | null;
  canvasHeightPx: number | null;
};

const SHADOW_FILTERS: ShadowFilter[] = ['hard', 'pcf-3x3', 'pcf-5x5'];
const SHADOW_TECHNIQUES: ShadowTechnique[] = ['approximate', 'shadow-map'];
const SHADOW_ATLAS_SIZES: Array<ShadowConfig['atlasSize']> = [1024, 2048, 4096, 8192];
const SHADOW_DIRECTIONAL_RESOLUTIONS: Array<ShadowConfig['directionalResolution']> = [512, 1024, 2048, 4096, 8192];
const SHADOW_SPOT_RESOLUTIONS: Array<ShadowConfig['spotResolution']> = [256, 512, 1024, 2048, 4096, 8192];
const SHADOW_POINT_RESOLUTIONS: Array<ShadowConfig['pointResolution']> = [256, 512, 1024, 2048, 4096, 8192];
const AO_QUALITIES: AmbientOcclusionConfig['quality'][] = ['low', 'medium', 'high'];
const TONEMAPPERS: Tonemapper[] = ['aces', 'filmic', 'reinhard'];
const ANTI_ALIASING_MODES: AntiAliasingConfig['mode'][] = ['none', 'fxaa', 'smaa'];

type RendererHudProps = {
  perfTelemetry: PerformanceTelemetry;
  cameraTelemetry: CameraTelemetry;
  onRendererConfigChange: (config: RendererConfig) => void;
  autoImportSettingsUrl?: string | null;
  /**
   * Optional accessor returning the current camera pose. When provided, the
   * camera is included in the saved settings JSON and applied on import.
   */
  getCurrentCamera?: () => CameraSettings | null;
  /** Optional callback invoked when imported settings include a camera pose. */
  onCameraChange?: (camera: CameraSettings) => void;
  /** Optional version label rendered next to the HUD title. */
  version?: string;
};

const DEFAULT_SLIDER_BOUNDS: Record<string, SliderBounds> = {
  cameraFovDegrees: { min: 30, max: 120, step: 0.25 },
  cameraPositionInterpolationSpeed: { min: 0.001, max: 1, step: 0.001 },
  cameraForwardInterpolationSpeed: { min: 0.001, max: 1, step: 0.001 },
  cameraPositionInterpolationDistanceThreshold: { min: 0, max: 1, step: 0.0000000001 },
  cameraForwardInterpolationDistanceThreshold: { min: 0, max: 1, step: 0.0000000001 },
  clusteredTileSizeX: { min: 8, max: 64, step: 1 },
  clusteredTileSizeY: { min: 8, max: 64, step: 1 },
  clusteredZSlices: { min: 4, max: 64, step: 1 },
  clusteredMaxLightsPerCluster: { min: 16, max: 512, step: 1 },
  lightsMaxPointLights: { min: 16, max: 2048, step: 1 },
  lightsMaxSpotLights: { min: 8, max: 1024, step: 1 },
  lightsMaxDirectionalLights: { min: 0, max: 8, step: 1 },
  lightsMaxAreaLights: { min: 0, max: 128, step: 1 },
  shadowFilterIndex: { min: 0, max: SHADOW_FILTERS.length - 1, step: 1 },
  shadowAtlasSizeIndex: { min: 0, max: SHADOW_ATLAS_SIZES.length - 1, step: 1 },
  shadowCascadeCount: { min: 1, max: 4, step: 1 },
  shadowDirectionalResolutionIndex: { min: 0, max: SHADOW_DIRECTIONAL_RESOLUTIONS.length - 1, step: 1 },
  shadowSpotResolutionIndex: { min: 0, max: SHADOW_SPOT_RESOLUTIONS.length - 1, step: 1 },
  shadowPointResolutionIndex: { min: 0, max: SHADOW_POINT_RESOLUTIONS.length - 1, step: 1 },
  shadowMapBias: { min: 0, max: 0.02, step: 0.0001 },
  shadowMapSoftness: { min: 0, max: 4, step: 0.01 },
  shadowMapStrength: { min: 0, max: 1, step: 0.01 },
  keyLightAzimuthDeg: { min: -180, max: 180, step: 1 },
  keyLightElevationDeg: { min: -89, max: 89, step: 1 },
  pointShadowStrength: { min: 0, max: 2.5, step: 0.01 },
  pointShadowSoftness: { min: 0.1, max: 0.95, step: 0.01 },
  spotShadowStrength: { min: 0, max: 2.5, step: 0.01 },
  spotShadowSoftness: { min: 0.1, max: 0.95, step: 0.01 },
  areaShadowStrength: { min: 0, max: 2.5, step: 0.01 },
  areaShadowSoftness: { min: 0.1, max: 0.95, step: 0.01 },
  aoQualityIndex: { min: 0, max: AO_QUALITIES.length - 1, step: 1 },
  aoSampleCount: { min: 1, max: 64, step: 1 },
  aoRadius: { min: 0.01, max: 4, step: 0.01 },
  aoIntensity: { min: 0, max: 4, step: 0.01 },
  bloomThreshold: { min: 0, max: 4, step: 0.01 },
  bloomKnee: { min: 0, max: 2, step: 0.01 },
  bloomIntensity: { min: 0, max: 4, step: 0.01 },
  bloomMipCount: { min: 1, max: 10, step: 1 },
  emissiveEffectsTrailLength: { min: 0, max: 0.9995, step: 0.001 },
  emissiveEffectsBlur: { min: 0, max: 4, step: 0.01 },
  emissiveEffectsBoost: { min: 0, max: 30, step: 0.01 },
  reflectionProbeMaxCount: { min: 0, max: 4, step: 1 },
  reflectionPlanarMaxCount: { min: 0, max: 2, step: 1 },
  reflectionProbeStrength: { min: 0, max: 2, step: 0.01 },
  reflectionPlanarStrength: { min: 0, max: 2, step: 0.01 },
  reflectionEdgeFadeStart: { min: 0, max: 0.999, step: 0.001 },
  reflectionEdgeFadeEnd: { min: 0.001, max: 1, step: 0.001 },
  dofFocusDistance: { min: 0.1, max: 300, step: 0.1 },
  dofFocusRange: { min: 0.001, max: 120, step: 0.001 },
  dofAperture: { min: 0, max: 16, step: 0.01 },
  dofMaxCoC: { min: 0, max: 128, step: 0.1 },
  gradingTonemapperIndex: { min: 0, max: TONEMAPPERS.length - 1, step: 1 },
  gradingExposure: { min: -10, max: 10, step: 0.01 },
  gradingContrast: { min: 0, max: 4, step: 0.01 },
  gradingSaturation: { min: 0, max: 4, step: 0.01 },
  gradingTemperature: { min: -2, max: 2, step: 0.01 },
  gradingTint: { min: -2, max: 2, step: 0.01 },
  motionBlurIntensity: { min: 0, max: 3, step: 0.01 },
  motionBlurShutterAngle: { min: 0, max: 720, step: 1 },
  motionBlurSampleCount: { min: 1, max: 64, step: 1 },
  lightShaftsIntensity: { min: 0, max: 4, step: 0.01 },
  lightShaftsDecay: { min: 0, max: 1, step: 0.01 },
  lightShaftsSampleCount: { min: 4, max: 512, step: 1 },
  lightShaftsThreshold: { min: 0, max: 4, step: 0.01 },
  keyLightSourceRadius: { min: 0.01, max: 1, step: 0.01 },
  keyLightSourceEdgeSoftness: { min: 0, max: 1, step: 0.01 },
  keyLightIntensity: { min: 0, max: 20, step: 0.01 },
  keyLightColorR: { min: 0, max: 1, step: 0.01 },
  keyLightColorG: { min: 0, max: 1, step: 0.01 },
  keyLightColorB: { min: 0, max: 1, step: 0.01 },
  lightingFillStrength: { min: 0, max: 2, step: 0.01 },
  lightingAmbientStrength: { min: 0, max: 2, step: 0.01 },
  lightingEnvironmentSpecularStrength: { min: 0, max: 2, step: 0.01 },
  lightingShadowMinVisibility: { min: 0, max: 1, step: 0.01 },
  fogColorR: { min: 0, max: 1, step: 0.01 },
  fogColorG: { min: 0, max: 1, step: 0.01 },
  fogColorB: { min: 0, max: 1, step: 0.01 },
  fogStartDistance: { min: 0, max: 500, step: 0.1 },
  fogEndDistance: { min: 0.1, max: 1000, step: 0.1 },
  fogDensity: { min: 0, max: 1, step: 0.001 },
  fogHeightFalloff: { min: 0, max: 2, step: 0.001 },
  envHorizonBlendStart: { min: -1, max: 1, step: 0.001 },
  envHorizonBlendEnd: { min: -1, max: 1, step: 0.001 },
  envHorizonFogInfluence: { min: 0, max: 1, step: 0.001 },
  envGroundLift: { min: 0, max: 0.2, step: 0.001 },
  envSkyAboveR: { min: 0, max: 1, step: 0.001 },
  envSkyAboveG: { min: 0, max: 1, step: 0.001 },
  envSkyAboveB: { min: 0, max: 1, step: 0.001 },
  envSkyBelowR: { min: 0, max: 1, step: 0.001 },
  envSkyBelowG: { min: 0, max: 1, step: 0.001 },
  envSkyBelowB: { min: 0, max: 1, step: 0.001 },
  envFogR: { min: 0, max: 1, step: 0.001 },
  envFogG: { min: 0, max: 1, step: 0.001 },
  envFogB: { min: 0, max: 1, step: 0.001 },
  frustumPadding: { min: 1, max: 3, step: 0.01 },
  antiAliasingModeIndex: { min: 0, max: ANTI_ALIASING_MODES.length - 1, step: 1 },
  performanceTargetFps: { min: 5, max: 240, step: 1 },
  lodRenderScale: { min: 0.25, max: 1, step: 0.05 },
  lodInstanceDensity: { min: 0, max: 1, step: 0.05 },
  lodTessellationFactor: { min: 0.25, max: 1, step: 0.05 },
  lodShadowDistanceMultiplier: { min: 0.25, max: 2, step: 0.05 },
  lodMipLodBias: { min: -2, max: 4, step: 0.25 },
};

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(max, Math.max(min, value));
};

const clampInt = (value: number, min: number, max: number): number => {
  return Math.round(clamp(value, min, max));
};

const sanitizeBounds = (candidate: SliderBounds, fallback: SliderBounds): SliderBounds => {
  const min = Number.isFinite(candidate.min) ? candidate.min : fallback.min;
  const max = Number.isFinite(candidate.max) ? candidate.max : fallback.max;
  const step = Number.isFinite(candidate.step) && candidate.step > 0 ? candidate.step : fallback.step;
  if (min < max) {
    return { min, max, step };
  }
  return { min, max: min + step, step };
};

const sliderValueFromEvent = (value: string, fallback: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return parsed;
};

type SliderControlProps = {
  id: string;
  label: string;
  value: number;
  bounds: SliderBounds;
  onValueChange: (value: number) => void;
  onBoundsChange: (side: 'min' | 'max', value: number) => void;
  onExport?: () => void;
};

type ExportableSliderControlProps = SliderControlProps & {
  onExportSlider: (id: string) => void | Promise<void>;
};

type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

type SelectControlProps = {
  id: string;
  label: string;
  value: string;
  options: SelectOption[];
  onValueChange: (value: string) => void;
  onExport?: () => void;
};

type ExportableSelectControlProps = SelectControlProps & {
  onExportSelect: (id: string) => void | Promise<void>;
};

const ExportIconButton = ({ onClick, title }: { onClick: () => void; title: string }) => {
  return (
    <button
      type="button"
      className="icon-button"
      title={title}
      aria-label={title}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3a1 1 0 0 1 1 1v8.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42l2.3 2.3V4a1 1 0 0 1 1-1Zm-7 14a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z" />
      </svg>
    </button>
  );
};

// Tooltip explanations for disclosure groups
const DISCLOSURE_TOOLTIPS: Record<string, string> = {
  'Ambient Occlusion': 'Screen-space ambient occlusion for contact shadows and depth cues.',
  'Anti-Aliasing': 'Reduces jagged edges using post-process filters.',
  'Bloom': 'Simulates light bleed for bright highlights.',
  'Camera': 'Camera position, direction, field of view, and movement smoothing.',
  'Clustering': 'Enables clustered lighting for efficient light management.',
  'Depth of Field': 'Simulates camera focus blur based on distance.',
  'Emissive Effects': 'Glow and light trails for emissive materials.',
  'Light Shafts': 'Volumetric light rays (god rays) from bright sources.',
  'Environment': 'Sky, horizon, and environmental lighting settings.',
  'Horizon Shape': 'Controls the blend and shape of the horizon.',
  'Sky Above Horizon': 'Sky color above the horizon.',
  'Sky Below Horizon': 'Sky color below the horizon.',
  'Horizon Fog Color': 'Fog color at the horizon.',
  'Fog': 'Atmospheric fog for depth and mood.',
  'Frustum Culling': 'Culls objects outside the camera view for performance.',
  'Global Illumination': 'Indirect lighting and ambient effects.',
  'Key Light': 'Main directional light (sun/spot).',
  'Color': 'Key light color.',
  'Grading': 'Color grading and tone mapping.',
  'Lights': 'Maximum number of dynamic lights.',
  'Motion Blur': 'Simulates camera motion blur.',
  'Performance / Quality': 'Performance and quality trade-offs.',
  'Advanced': 'Advanced LOD and quality controls.',
  'LOD': 'Level of Detail and quality settings.',
  'Texture Compression': 'Texture compression format preferences.',
  'Reflections': 'Screen-space and probe-based reflections.',
  'Shadows': 'Shadow rendering and filtering.',
  'Shared': 'Shared shadow settings.',
  'Directional': 'Directional light shadow settings.',
  'Point': 'Point light shadow settings.',
  'Spot': 'Spot light shadow settings.',
  'Area': 'Area light shadow settings.',
};

const DisclosureSummary = ({
  label,
  onExport,
}: {
  label: string;
  onExport: () => void;
}) => {
  return (
    <>
      <summary title={DISCLOSURE_TOOLTIPS[label] || undefined}>{label}</summary>
      <div className="disclosure-action-row">
        <ExportIconButton onClick={onExport} title={`Export ${label}`} />
      </div>
    </>
  );
};

// Tooltip explanations for sliders and select controls
const INPUT_TOOLTIPS: Record<string, string> = {
  // Ambient Occlusion
  'ao-quality': 'Ambient occlusion quality (higher = better, slower).',
  'ao-samples': 'Number of AO samples per pixel.',
  'ao-radius': 'AO sample radius in world units.',
  'ao-intensity': 'Strength of ambient occlusion effect.',
  // Anti-Aliasing
  'anti-aliasing-mode': 'Anti-aliasing filter (FXAA/SMAA).',
  // Bloom
  'bloom-threshold': 'Brightness threshold for bloom.',
  'bloom-knee': 'Softness of bloom threshold.',
  'bloom-intensity': 'Bloom effect strength.',
  'bloom-mips': 'Number of bloom blur iterations.',
  // Camera
  'camera-fov': 'Vertical field of view (degrees).',
  'camera-position-interpolation': 'Camera position movement smoothing (1 = snap).',
  'camera-position-interpolation-threshold': 'Camera position snap threshold in world units.',
  'camera-forward-interpolation': 'Camera rotation + FOV movement smoothing (1 = snap).',
  'camera-forward-interpolation-threshold': 'Camera forward snap threshold in radians / FOV units.',
  // Clustering
  'clustered-tile-size-x': 'Cluster grid size (X axis).',
  'clustered-tile-size-y': 'Cluster grid size (Y axis).',
  'clustered-z-slices': 'Number of cluster slices (Z axis).',
  'clustered-max-lights': 'Max lights per cluster cell.',
  // Depth of Field
  'dof-focus-distance': 'Focus distance from camera.',
  'dof-focus-range': 'Depth range in focus.',
  'dof-aperture': 'Aperture size (blur amount).',
  'dof-max-coc': 'Maximum circle of confusion (blur radius).',
  // Emissive Effects
  'emissive-effects-trail-length': 'Length of emissive trails.',
  'emissive-effects-blur': 'Blur applied to emissive trails.',
  'emissive-effects-boost': 'Intensity boost for emissive effects.',
  // Light Shafts
  'light-shafts-intensity': 'Strength of light shafts (god rays).',
  'light-shafts-decay': 'Decay rate of light shafts.',
  'light-shafts-samples': 'Number of radial samples for shafts.',
  'light-shafts-threshold': 'Brightness threshold for shafts.',
  // Environment
  'env-horizon-blend-start': 'Start of horizon blend region.',
  'env-horizon-blend-end': 'End of horizon blend region.',
  'env-horizon-fog': 'Influence of fog at horizon.',
  'env-ground-lift': 'Vertical lift of ground plane.',
  'env-sky-above-r': 'Red channel for sky above horizon.',
  'env-sky-above-g': 'Green channel for sky above horizon.',
  'env-sky-above-b': 'Blue channel for sky above horizon.',
  'env-sky-below-r': 'Red channel for sky below horizon.',
  'env-sky-below-g': 'Green channel for sky below horizon.',
  'env-sky-below-b': 'Blue channel for sky below horizon.',
  'env-fog-r': 'Red channel for horizon fog color.',
  'env-fog-g': 'Green channel for horizon fog color.',
  'env-fog-b': 'Blue channel for horizon fog color.',
  // Fog
  'fog-color-r': 'Fog color (red channel).',
  'fog-color-g': 'Fog color (green channel).',
  'fog-color-b': 'Fog color (blue channel).',
  'fog-start': 'Fog start distance.',
  'fog-end': 'Fog end distance.',
  'fog-density': 'Fog density (thickness).',
  'fog-height-falloff': 'Vertical falloff for fog.',
  // Frustum Culling
  'frustum-padding': 'Extra padding for culling bounds.',
  // Global Illumination
  'lighting-fill-strength': 'Strength of fill (ambient) light.',
  'lighting-ambient-strength': 'Ambient light intensity.',
  'lighting-env-spec-strength': 'Environment specular intensity.',
  'lighting-shadow-min': 'Minimum shadow visibility.',
  'key-light-source-radius': 'Key light source radius.',
  'key-light-edge-softness': 'Softness of key light edge.',
  'key-light-azimuth': 'Key light azimuth angle.',
  'key-light-elevation': 'Key light elevation angle.',
  'key-light-intensity': 'Key light intensity.',
  'key-light-color-r': 'Key light color (red).',
  'key-light-color-g': 'Key light color (green).',
  'key-light-color-b': 'Key light color (blue).',
  // Grading
  'grading-tonemapper': 'Tonemapping operator.',
  'grading-exposure': 'Exposure adjustment.',
  'grading-contrast': 'Contrast adjustment.',
  'grading-saturation': 'Saturation adjustment.',
  'grading-temperature': 'White balance temperature.',
  'grading-tint': 'White balance tint.',
  // Lights
  'lights-max-point': 'Maximum number of point lights.',
  'lights-max-spot': 'Maximum number of spot lights.',
  'lights-max-directional': 'Maximum number of directional lights.',
  'lights-max-area': 'Maximum number of area lights.',
  // Motion Blur
  'motion-blur-intensity': 'Motion blur strength.',
  'motion-blur-shutter': 'Shutter angle for blur.',
  'motion-blur-samples': 'Number of blur samples.',
  // Performance / Quality
  'performance-target-fps': 'Target frames per second.',
  'lod-render-scale': 'Internal rendering resolution scale.',
  'lod-instance-density': 'Density of mesh instances.',
  'lod-tessellation-factor': 'Mesh tessellation factor.',
  'lod-shadow-distance-multiplier': 'Shadow draw distance multiplier.',
  'lod-max-texture-size': 'Maximum texture size (LOD).',
  'lod-mip-lod-bias': 'Texture mipmap LOD bias.',
  'lod-max-anisotropy': 'Max anisotropic filtering level.',
  // Reflections
  'reflections-probe-max-count': 'Max number of reflection probes.',
  'reflections-probe-strength': 'Reflection probe strength.',
  'reflections-planar-max-count': 'Max planar reflections.',
  'reflections-planar-strength': 'Planar reflection strength.',
  'reflections-edge-fade-start': 'Reflection edge fade start.',
  'reflections-edge-fade-end': 'Reflection edge fade end.',
  // Shadows
  'shadow-filter': 'Shadow filtering method.',
  'shadow-atlas': 'Shadow map atlas size.',
  'shadow-map-bias': 'Bias to reduce shadow acne.',
  'shadow-cascades': 'Number of shadow cascades.',
  'shadow-directional-resolution': 'Directional shadow map resolution.',
  'shadow-map-softness': 'Directional shadow softness.',
  'shadow-map-strength': 'Directional shadow strength.',
  'shadow-point-resolution': 'Point shadow map resolution.',
  'point-shadow-strength': 'Point shadow strength.',
  'point-shadow-softness': 'Point shadow softness.',
  'shadow-spot-resolution': 'Spot shadow map resolution.',
  'spot-shadow-strength': 'Spot shadow strength.',
  'spot-shadow-softness': 'Spot shadow softness.',
  'area-shadow-strength': 'Area shadow strength.',
  'area-shadow-softness': 'Area shadow softness.',
};

const SliderControl = ({
  id,
  label,
  value,
  bounds,
  onValueChange,
  onBoundsChange,
  onExport,
}: SliderControlProps) => {
  const clampedValue = clamp(value, bounds.min, bounds.max);
  const [draftValue, setDraftValue] = useState<string>(() => String(clampedValue));
  const numberInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (document.activeElement !== numberInputRef.current) {
      setDraftValue(String(clampedValue));
    }
  }, [clampedValue]);

  const commitDraftValue = useCallback(() => {
    const parsed = Number(draftValue);
    if (Number.isFinite(parsed)) {
      onValueChange(parsed);
    }
  }, [draftValue, onValueChange]);

  void onBoundsChange;
  const tooltip = INPUT_TOOLTIPS[id];
  return (
    <div className="slider-control">
      <label htmlFor={id} className="slider-label-row" title={tooltip}>
        <span>{label}</span>
        {onExport ? <ExportIconButton onClick={onExport} title={`Export ${label}`} /> : null}
      </label>
      <input
        id={id}
        name={id}
        type="range"
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        value={clampedValue}
        onChange={(event) => onValueChange(sliderValueFromEvent(event.target.value, clampedValue))}
        title={tooltip}
      />
      <input
        id={`${id}-value`}
        name={`${id}-value`}
        ref={numberInputRef}
        type="number"
        value={draftValue}
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        onChange={(event) => setDraftValue(event.target.value)}
        onBlur={commitDraftValue}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur();
          }
          if (event.key === 'Escape') {
            setDraftValue(String(clampedValue));
            event.currentTarget.blur();
          }
        }}
        title={tooltip}
      />
    </div>
  );
};

const ExportableSliderControl = ({ onExportSlider, ...props }: ExportableSliderControlProps) => {
  return <SliderControl {...props} onExport={() => { void onExportSlider(props.id); }} />;
};

const SelectControl = ({
  id,
  label,
  value,
  options,
  onValueChange,
  onExport,
}: SelectControlProps) => {
  const tooltip = INPUT_TOOLTIPS[id];
  return (
    <div className="slider-control">
      <label htmlFor={id} className="slider-label-row" title={tooltip}>
        <span>{label}</span>
        {onExport ? <ExportIconButton onClick={onExport} title={`Export ${label}`} /> : null}
      </label>
      <select id={id} name={id} value={value} onChange={(event) => onValueChange(event.target.value)} title={tooltip}>
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
};

const ExportableSelectControl = ({ onExportSelect, ...props }: ExportableSelectControlProps) => {
  return <SelectControl {...props} onExport={() => { void onExportSelect(props.id); }} />;
};

const formatVec3Component = (value: number): string => value.toFixed(3);

type Vec3FieldControlProps = {
  id: string;
  label: string;
  value: [number, number, number];
  onCommit: (next: [number, number, number]) => void;
};

const Vec3FieldControl = ({ id, label, value, onCommit }: Vec3FieldControlProps) => {
  const [drafts, setDrafts] = useState<[string, string, string]>(() => [
    formatVec3Component(value[0]),
    formatVec3Component(value[1]),
    formatVec3Component(value[2]),
  ]);
  const focusedIndexRef = useRef<number | null>(null);
  const inputRefs = [
    useRef<HTMLInputElement | null>(null),
    useRef<HTMLInputElement | null>(null),
    useRef<HTMLInputElement | null>(null),
  ] as const;

  useEffect(() => {
    setDrafts((current) => {
      const next: [string, string, string] = [current[0], current[1], current[2]];
      let changed = false;
      for (let i = 0; i < 3; i += 1) {
        if (focusedIndexRef.current === i) {
          continue;
        }
        const formatted = formatVec3Component(value[i]);
        if (formatted !== next[i]) {
          next[i] = formatted;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [value]);

  const commitDrafts = useCallback((draftValues: [string, string, string]) => {
    const parsed: [number, number, number] = [value[0], value[1], value[2]];
    let anyValid = false;
    for (let i = 0; i < 3; i += 1) {
      const candidate = Number(draftValues[i]);
      if (Number.isFinite(candidate)) {
        parsed[i] = candidate;
        anyValid = true;
      }
    }
    if (!anyValid) {
      return;
    }
    onCommit(parsed);
  }, [onCommit, value]);

  return (
    <div className="slider-control vec3-field-control">
      <label htmlFor={`${id}-x`} className="slider-label-row">
        <span>{label}</span>
      </label>
      <div className="vec3-field-row">
        {[0, 1, 2].map((index) => {
          const axisLabel = index === 0 ? 'X' : index === 1 ? 'Y' : 'Z';
          const inputId = `${id}-${axisLabel.toLowerCase()}`;
          return (
            <input
              key={inputId}
              id={inputId}
              name={inputId}
              ref={inputRefs[index]}
              type="number"
              step="any"
              aria-label={`${label} ${axisLabel}`}
              value={drafts[index]}
              onFocus={() => {
                focusedIndexRef.current = index;
              }}
              onChange={(event) => {
                const nextValue = event.target.value;
                setDrafts((current) => {
                  const next: [string, string, string] = [current[0], current[1], current[2]];
                  next[index] = nextValue;
                  return next;
                });
              }}
              onBlur={() => {
                focusedIndexRef.current = null;
                commitDrafts(drafts);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur();
                }
                if (event.key === 'Escape') {
                  setDrafts((current) => {
                    const next: [string, string, string] = [current[0], current[1], current[2]];
                    next[index] = formatVec3Component(value[index]);
                    return next;
                  });
                  event.currentTarget.blur();
                }
              }}
            />
          );
        })}
      </div>
    </div>
  );
};

const formatPercent = (value: number | null): string => {
  if (!Number.isFinite(value)) {
    return 'n/a';
  }
  return `${(value ?? 0).toFixed(1)}%`;
};

const formatMegabytes = (value: number | null): string => {
  if (!Number.isFinite(value)) {
    return 'n/a';
  }
  return `${(value ?? 0).toFixed(1)} MB`;
};

export const RendererHud = ({
  perfTelemetry,
  cameraTelemetry,
  onRendererConfigChange,
  autoImportSettingsUrl,
  getCurrentCamera,
  onCameraChange,
  version,
}: RendererHudProps) => {
  const [debugView, setDebugView] = useState<DebugView>('off');
  const [panelSettings, setPanelSettings] = useState<PanelSettings>(createDefaultPanelSettings());
  const [sliderBounds, setSliderBounds] = useState<Record<string, SliderBounds>>({
    ...DEFAULT_SLIDER_BOUNDS,
  });
  const availableDebugViews = DEBUG_VIEWS;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoImportRequestIdRef = useRef(0);

  const setBoundsValue = useCallback((key: string, side: 'min' | 'max', value: number) => {
    setSliderBounds((current: Record<string, SliderBounds>) => {
      const defaultBounds = DEFAULT_SLIDER_BOUNDS[key];
      const active = current[key] ?? defaultBounds;
      if (!active || !defaultBounds || !Number.isFinite(value)) {
        return current;
      }
      const nextCandidate = {
        ...active,
        [side]: value,
      };
      const next = sanitizeBounds(nextCandidate, defaultBounds);
      return {
        ...current,
        [key]: next,
      };
    });
  }, []);

  const updatePanelSettings: (updater: (current: PanelSettings) => PanelSettings) => void = useCallback((updater: (current: PanelSettings) => PanelSettings) => {
    setPanelSettings((current: PanelSettings) => {
      return updater(current);
    });
  }, []);

  const saveJsonPayload = useCallback(async (payload: unknown, suggestedName: string) => {
    const serialized = JSON.stringify(payload, null, 2);
    const blob = new Blob([serialized], { type: 'application/json' });

    const pickerWindow = window as Window & {
      showSaveFilePicker?: (options?: {
        suggestedName?: string;
        excludeAcceptAllOption?: boolean;
        types?: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<{
        createWritable: () => Promise<{
          write: (data: Blob) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };

    const showSaveFilePicker = pickerWindow.showSaveFilePicker;
    if (showSaveFilePicker) {
      let handle: Awaited<ReturnType<typeof showSaveFilePicker>> | undefined;
      try {
        handle = await showSaveFilePicker.call(pickerWindow, {
          suggestedName,
          excludeAcceptAllOption: true,
          types: [
            {
              description: 'JSON Files',
              accept: {
                'application/json': ['.json'],
              },
            },
          ],
        });
      } catch (error: unknown) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        console.warn('Native save dialog failed; falling back to browser download.', error);
      }

      if (handle) {
        try {
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return;
        } catch (error: unknown) {
          console.warn('Native settings write failed; falling back to browser download.', error);
        }
      }
    }

    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = suggestedName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }, []);

  const exportSettings = useCallback(async () => {
    const payload: SettingsPayload = {
      version: 1,
      debugView,
      panelSettings,
      sliderBounds,
    };
    const currentCamera = getCurrentCamera?.() ?? null;
    if (currentCamera) {
      payload.camera = currentCamera;
    }
    await saveJsonPayload(payload, 'stunner-settings.json');
  }, [debugView, getCurrentCamera, panelSettings, saveJsonPayload, sliderBounds]);

  const exportPanelSettingsPath = useCallback(async (path: string[], value: unknown, nameHint: string) => {
    const payload = exportPanelSettingsPathObject(path, value);
    await saveJsonPayload(payload, `stunner-${nameHint}.json`);
  }, [saveJsonPayload]);

  const exportSliderById = useCallback(async (id: string) => {
    const pathById: Record<string, { path: string[]; value: unknown }> = {
      'clustered-tile-size-x': { path: ['clustered', 'tileSizeX'], value: panelSettings.clustered.tileSizeX },
      'clustered-tile-size-y': { path: ['clustered', 'tileSizeY'], value: panelSettings.clustered.tileSizeY },
      'clustered-z-slices': { path: ['clustered', 'zSlices'], value: panelSettings.clustered.zSlices },
      'clustered-max-lights': { path: ['clustered', 'maxLightsPerCluster'], value: panelSettings.clustered.maxLightsPerCluster },
      'lights-max-point': { path: ['lights', 'maxPointLights'], value: panelSettings.lights.maxPointLights },
      'lights-max-spot': { path: ['lights', 'maxSpotLights'], value: panelSettings.lights.maxSpotLights },
      'lights-max-directional': { path: ['lights', 'maxDirectionalLights'], value: panelSettings.lights.maxDirectionalLights },
      'lights-max-area': { path: ['lights', 'maxAreaLights'], value: panelSettings.lights.maxAreaLights },
      'ao-quality': { path: ['ambientOcclusion', 'quality'], value: panelSettings.ambientOcclusion.quality },
      'ao-samples': { path: ['ambientOcclusion', 'sampleCount'], value: panelSettings.ambientOcclusion.sampleCount },
      'ao-radius': { path: ['ambientOcclusion', 'radius'], value: panelSettings.ambientOcclusion.radius },
      'ao-intensity': { path: ['ambientOcclusion', 'intensity'], value: panelSettings.ambientOcclusion.intensity },
      'bloom-threshold': { path: ['bloom', 'threshold'], value: panelSettings.bloom.threshold },
      'bloom-knee': { path: ['bloom', 'knee'], value: panelSettings.bloom.knee },
      'bloom-intensity': { path: ['bloom', 'intensity'], value: panelSettings.bloom.intensity },
      'bloom-mips': { path: ['bloom', 'mipCount'], value: panelSettings.bloom.mipCount },
      'emissive-effects-trail-length': { path: ['emissiveEffects', 'trailLength'], value: panelSettings.emissiveEffects.trailLength },
      'emissive-effects-blur': { path: ['emissiveEffects', 'blur'], value: panelSettings.emissiveEffects.blur },
      'emissive-effects-boost': { path: ['emissiveEffects', 'boost'], value: panelSettings.emissiveEffects.boost },
      'light-shafts-intensity': { path: ['emissiveEffects', 'lightShafts', 'intensity'], value: panelSettings.emissiveEffects.lightShafts.intensity },
      'light-shafts-decay': { path: ['emissiveEffects', 'lightShafts', 'decay'], value: panelSettings.emissiveEffects.lightShafts.decay },
      'light-shafts-samples': { path: ['emissiveEffects', 'lightShafts', 'sampleCount'], value: panelSettings.emissiveEffects.lightShafts.sampleCount },
      'light-shafts-threshold': { path: ['emissiveEffects', 'lightShafts', 'threshold'], value: panelSettings.emissiveEffects.lightShafts.threshold },
      'dof-focus-distance': { path: ['depthOfField', 'focusDistance'], value: panelSettings.depthOfField.focusDistance },
      'dof-focus-range': { path: ['depthOfField', 'focusRange'], value: panelSettings.depthOfField.focusRange },
      'dof-aperture': { path: ['depthOfField', 'aperture'], value: panelSettings.depthOfField.aperture },
      'dof-max-coc': { path: ['depthOfField', 'maxCoC'], value: panelSettings.depthOfField.maxCoC },
      'grading-tonemapper': { path: ['colorGrading', 'tonemapper'], value: panelSettings.colorGrading.tonemapper },
      'grading-exposure': { path: ['colorGrading', 'exposure'], value: panelSettings.colorGrading.exposure },
      'grading-contrast': { path: ['colorGrading', 'contrast'], value: panelSettings.colorGrading.contrast },
      'grading-saturation': { path: ['colorGrading', 'saturation'], value: panelSettings.colorGrading.saturation },
      'grading-temperature': { path: ['colorGrading', 'temperature'], value: panelSettings.colorGrading.temperature },
      'grading-tint': { path: ['colorGrading', 'tint'], value: panelSettings.colorGrading.tint },
      'motion-blur-intensity': { path: ['motionBlur', 'intensity'], value: panelSettings.motionBlur.intensity },
      'motion-blur-shutter': { path: ['motionBlur', 'shutterAngle'], value: panelSettings.motionBlur.shutterAngle },
      'motion-blur-samples': { path: ['motionBlur', 'sampleCount'], value: panelSettings.motionBlur.sampleCount },
      'reflections-mode': { path: ['reflections', 'mode'], value: panelSettings.reflections.mode },
      'reflections-probe-max-count': { path: ['reflections', 'probe', 'maxProbeCount'], value: panelSettings.reflections.probe.maxProbeCount },
      'reflections-probe-strength': { path: ['reflections', 'probe', 'strength'], value: panelSettings.reflections.probe.strength },
      'reflections-planar-max-count': { path: ['reflections', 'planar', 'maxPlanarCount'], value: panelSettings.reflections.planar.maxPlanarCount },
      'reflections-planar-strength': { path: ['reflections', 'planar', 'strength'], value: panelSettings.reflections.planar.strength },
      'reflections-edge-fade-start': { path: ['reflections', 'edgeFadeStart'], value: panelSettings.reflections.edgeFadeStart },
      'reflections-edge-fade-end': { path: ['reflections', 'edgeFadeEnd'], value: panelSettings.reflections.edgeFadeEnd },
      'shadow-filter': { path: ['shadows', 'filter'], value: panelSettings.shadows.filter },
      'shadow-atlas': { path: ['shadows', 'atlasSize'], value: panelSettings.shadows.atlasSize },
      'shadow-map-bias': { path: ['shadows', 'shadowMapBias'], value: panelSettings.shadows.shadowMapBias },
      'shadow-cascades': { path: ['shadows', 'cascadeCount'], value: panelSettings.shadows.cascadeCount },
      'shadow-directional-resolution': { path: ['shadows', 'directionalResolution'], value: panelSettings.shadows.directionalResolution },
      'shadow-directional-softness': { path: ['shadows', 'shadowMapSoftness'], value: panelSettings.shadows.shadowMapSoftness },
      'shadow-directional-strength': { path: ['shadows', 'shadowMapStrength'], value: panelSettings.shadows.shadowMapStrength },
      'shadow-point-resolution': { path: ['shadows', 'pointResolution'], value: panelSettings.shadows.pointResolution },
      'shadow-point-strength': { path: ['shadows', 'pointShadowStrength'], value: panelSettings.shadows.pointShadowStrength },
      'shadow-point-softness': { path: ['shadows', 'pointShadowSoftness'], value: panelSettings.shadows.pointShadowSoftness },
      'shadow-spot-resolution': { path: ['shadows', 'spotResolution'], value: panelSettings.shadows.spotResolution },
      'shadow-spot-strength': { path: ['shadows', 'spotShadowStrength'], value: panelSettings.shadows.spotShadowStrength },
      'shadow-spot-softness': { path: ['shadows', 'spotShadowSoftness'], value: panelSettings.shadows.spotShadowSoftness },
      'shadow-area-strength': { path: ['shadows', 'areaShadowStrength'], value: panelSettings.shadows.areaShadowStrength },
      'shadow-area-softness': { path: ['shadows', 'areaShadowSoftness'], value: panelSettings.shadows.areaShadowSoftness },
      'key-light-source-radius': { path: ['globalIllumination', 'keyLightSourceRadius'], value: panelSettings.globalIllumination.keyLightSourceRadius },
      'key-light-edge-softness': { path: ['globalIllumination', 'keyLightSourceEdgeSoftness'], value: panelSettings.globalIllumination.keyLightSourceEdgeSoftness },
      'key-light-azimuth': { path: ['globalIllumination', 'keyLightAzimuthDeg'], value: panelSettings.globalIllumination.keyLightAzimuthDeg },
      'key-light-elevation': { path: ['globalIllumination', 'keyLightElevationDeg'], value: panelSettings.globalIllumination.keyLightElevationDeg },
      'key-light-intensity': { path: ['globalIllumination', 'keyLightIntensity'], value: panelSettings.globalIllumination.keyLightIntensity },
      'key-light-color-r': { path: ['globalIllumination', 'keyLightColor'], value: panelSettings.globalIllumination.keyLightColor },
      'key-light-color-g': { path: ['globalIllumination', 'keyLightColor'], value: panelSettings.globalIllumination.keyLightColor },
      'key-light-color-b': { path: ['globalIllumination', 'keyLightColor'], value: panelSettings.globalIllumination.keyLightColor },
      'lighting-fill-strength': { path: ['globalIllumination', 'fillLightStrength'], value: panelSettings.globalIllumination.fillLightStrength },
      'lighting-ambient-strength': { path: ['globalIllumination', 'ambientStrength'], value: panelSettings.globalIllumination.ambientStrength },
      'lighting-env-spec-strength': { path: ['globalIllumination', 'environmentSpecularStrength'], value: panelSettings.globalIllumination.environmentSpecularStrength },
      'lighting-shadow-min': { path: ['globalIllumination', 'shadowMinVisibility'], value: panelSettings.globalIllumination.shadowMinVisibility },
      'fog-color-r': { path: ['fog', 'color'], value: panelSettings.fog.color },
      'fog-color-g': { path: ['fog', 'color'], value: panelSettings.fog.color },
      'fog-color-b': { path: ['fog', 'color'], value: panelSettings.fog.color },
      'fog-start': { path: ['fog', 'startDistance'], value: panelSettings.fog.startDistance },
      'fog-end': { path: ['fog', 'endDistance'], value: panelSettings.fog.endDistance },
      'fog-density': { path: ['fog', 'density'], value: panelSettings.fog.density },
      'fog-height-falloff': { path: ['fog', 'heightFalloff'], value: panelSettings.fog.heightFalloff },
      'env-horizon-blend-start': { path: ['environment', 'horizonBlendStart'], value: panelSettings.environment.horizonBlendStart },
      'env-horizon-blend-end': { path: ['environment', 'horizonBlendEnd'], value: panelSettings.environment.horizonBlendEnd },
      'env-horizon-fog': { path: ['environment', 'horizonFogInfluence'], value: panelSettings.environment.horizonFogInfluence },
      'env-ground-lift': { path: ['environment', 'groundLift'], value: panelSettings.environment.groundLift },
      'env-sky-above-r': { path: ['environment', 'skyColorAboveHorizon'], value: panelSettings.environment.skyColorAboveHorizon },
      'env-sky-above-g': { path: ['environment', 'skyColorAboveHorizon'], value: panelSettings.environment.skyColorAboveHorizon },
      'env-sky-above-b': { path: ['environment', 'skyColorAboveHorizon'], value: panelSettings.environment.skyColorAboveHorizon },
      'env-sky-below-r': { path: ['environment', 'skyColorBelowHorizon'], value: panelSettings.environment.skyColorBelowHorizon },
      'env-sky-below-g': { path: ['environment', 'skyColorBelowHorizon'], value: panelSettings.environment.skyColorBelowHorizon },
      'env-sky-below-b': { path: ['environment', 'skyColorBelowHorizon'], value: panelSettings.environment.skyColorBelowHorizon },
      'env-fog-r': { path: ['environment', 'horizonFogColor'], value: panelSettings.environment.horizonFogColor },
      'env-fog-g': { path: ['environment', 'horizonFogColor'], value: panelSettings.environment.horizonFogColor },
      'env-fog-b': { path: ['environment', 'horizonFogColor'], value: panelSettings.environment.horizonFogColor },
      'frustum-padding': { path: ['visibility', 'frustumCullingPadding'], value: panelSettings.visibility.frustumCullingPadding },
      'anti-aliasing-mode': { path: ['antiAliasing', 'mode'], value: panelSettings.antiAliasing.mode },
      'performance-target-fps': { path: ['performance', 'targetFps'], value: panelSettings.performance.targetFps },
      'performance-vsync': { path: ['performance', 'vsync'], value: panelSettings.performance.vsync },
      'lod-render-scale': { path: ['performance', 'lod', 'renderScale'], value: panelSettings.performance.lod.renderScale },
      'lod-enabled': { path: ['performance', 'lod', 'enabled'], value: panelSettings.performance.lod.enabled },
      'lod-quality-preset': { path: ['performance', 'lod', 'qualityPreset'], value: panelSettings.performance.lod.qualityPreset },
      'lod-instance-density': { path: ['performance', 'lod', 'instanceDensity'], value: panelSettings.performance.lod.instanceDensity },
      'lod-tessellation-factor': { path: ['performance', 'lod', 'tessellationFactor'], value: panelSettings.performance.lod.tessellationFactor },
      'lod-shadow-distance-multiplier': { path: ['performance', 'lod', 'shadowDistanceMultiplier'], value: panelSettings.performance.lod.shadowDistanceMultiplier },
      'lod-max-texture-size': { path: ['performance', 'lod', 'maxTextureSize'], value: panelSettings.performance.lod.maxTextureSize },
      'lod-mip-lod-bias': { path: ['performance', 'lod', 'mipLodBias'], value: panelSettings.performance.lod.mipLodBias },
      'lod-max-anisotropy': { path: ['performance', 'lod', 'maxAnisotropy'], value: panelSettings.performance.lod.maxAnisotropy },
      'lod-prefer-compressed': { path: ['performance', 'lod', 'preferCompressedTextures'], value: panelSettings.performance.lod.preferCompressedTextures },
      'lod-allowed-compressed': { path: ['performance', 'lod', 'allowedCompressedFormats'], value: panelSettings.performance.lod.allowedCompressedFormats },
    };
    const mapped = pathById[id];
    if (mapped) {
      await exportPanelSettingsPath(mapped.path, mapped.value, id);
      return;
    }
    // Camera sliders write a top-level `camera` payload rather than a
    // panelSettings patch \u2014 the camera lives outside the renderer config.
    if (id === 'camera-fov') {
      await saveJsonPayload({ camera: { fovDegrees: cameraTelemetry.fovDegrees } }, 'stunner-camera-fov.json');
      return;
    }
    if (id === 'camera-position-interpolation') {
      await saveJsonPayload(
        { camera: { positionInterpolationSpeed: cameraTelemetry.positionInterpolationSpeed } },
        'stunner-camera-position-interpolation.json',
      );
      return;
    }
    if (id === 'camera-forward-interpolation') {
      await saveJsonPayload(
        { camera: { forwardInterpolationSpeed: cameraTelemetry.forwardInterpolationSpeed } },
        'stunner-camera-forward-interpolation.json',
      );
      return;
    }
    if (id === 'camera-position-interpolation-threshold') {
      await saveJsonPayload(
        { camera: { positionInterpolationDistanceThreshold: cameraTelemetry.positionInterpolationDistanceThreshold } },
        'stunner-camera-position-threshold.json',
      );
      return;
    }
    if (id === 'camera-forward-interpolation-threshold') {
      await saveJsonPayload(
        { camera: { forwardInterpolationDistanceThreshold: cameraTelemetry.forwardInterpolationDistanceThreshold } },
        'stunner-camera-forward-threshold.json',
      );
      return;
    }
    return;
  }, [cameraTelemetry, exportPanelSettingsPath, panelSettings, saveJsonPayload]);

  const applyImportedSettings = useCallback((
    parsed: Partial<SettingsPayload>,
    options?: {
      resetPanelSettings?: boolean;
      resetSliderBounds?: boolean;
    },
  ) => {
    const resetPanelSettings = options?.resetPanelSettings ?? false;
    const resetSliderBounds = options?.resetSliderBounds ?? false;
    const legacyLightShafts = (parsed as {
      panelSettings?: { lightShafts?: RendererConfig['emissiveEffects']['lightShafts'] };
    }).panelSettings?.lightShafts;

    const legacyShadowTechniqueCandidate = (parsed as {
      panelSettings?: { shadows?: { technique?: unknown } };
    }).panelSettings?.shadows?.technique;
    const legacyShadowTechnique =
      legacyShadowTechniqueCandidate === 'approximate' || legacyShadowTechniqueCandidate === 'shadow-map'
        ? legacyShadowTechniqueCandidate
        : null;
    const legacyKeyLightAzimuthDegCandidate = (parsed as {
      panelSettings?: { shadows?: { keyLightAzimuthDeg?: unknown } };
    }).panelSettings?.shadows?.keyLightAzimuthDeg;
    const legacyKeyLightElevationDegCandidate = (parsed as {
      panelSettings?: { shadows?: { keyLightElevationDeg?: unknown } };
    }).panelSettings?.shadows?.keyLightElevationDeg;
    const legacyKeyLightAzimuthDeg = Number.isFinite(legacyKeyLightAzimuthDegCandidate)
      ? Number(legacyKeyLightAzimuthDegCandidate)
      : null;
    const legacyKeyLightElevationDeg = Number.isFinite(legacyKeyLightElevationDegCandidate)
      ? Number(legacyKeyLightElevationDegCandidate)
      : null;
    if (parsed.debugView && availableDebugViews.includes(parsed.debugView)) {
      setDebugView(parsed.debugView);
    }
    if (parsed.panelSettings) {
      updatePanelSettings((current) => {
        const baseSettings = resetPanelSettings ? createDefaultPanelSettings() : current;
        return {
        ...baseSettings,
        shadows: {
          ...baseSettings.shadows,
          ...parsed.panelSettings?.shadows,
          directionalTechnique:
            parsed.panelSettings?.shadows?.directionalTechnique ??
            legacyShadowTechnique ??
            baseSettings.shadows.directionalTechnique,
          pointTechnique:
            parsed.panelSettings?.shadows?.pointTechnique ??
            legacyShadowTechnique ??
            baseSettings.shadows.pointTechnique,
          spotTechnique:
            parsed.panelSettings?.shadows?.spotTechnique ??
            legacyShadowTechnique ??
            baseSettings.shadows.spotTechnique,
          areaTechnique:
            parsed.panelSettings?.shadows?.areaTechnique ??
            legacyShadowTechnique ??
            baseSettings.shadows.areaTechnique,
        },
        antiAliasing: {
          ...baseSettings.antiAliasing,
          ...parsed.panelSettings?.antiAliasing,
          mode:
            parsed.panelSettings?.antiAliasing?.mode
            ?? baseSettings.antiAliasing.mode,
        },
        ambientOcclusion: {
          ...baseSettings.ambientOcclusion,
          ...parsed.panelSettings?.ambientOcclusion,
        },
        clustered: {
          ...baseSettings.clustered,
          ...parsed.panelSettings?.clustered,
        },
        lights: {
          ...baseSettings.lights,
          ...parsed.panelSettings?.lights,
        },
        bloom: {
          ...baseSettings.bloom,
          ...parsed.panelSettings?.bloom,
        },
        emissiveEffects: {
          ...baseSettings.emissiveEffects,
          ...parsed.panelSettings?.emissiveEffects,
          lightShafts: {
            ...baseSettings.emissiveEffects.lightShafts,
            ...legacyLightShafts,
            ...parsed.panelSettings?.emissiveEffects?.lightShafts,
          },
        },
        reflections: {
          ...baseSettings.reflections,
          ...parsed.panelSettings?.reflections,
          probe: {
            ...baseSettings.reflections.probe,
            ...parsed.panelSettings?.reflections?.probe,
          },
          planar: {
            ...baseSettings.reflections.planar,
            ...parsed.panelSettings?.reflections?.planar,
          },
        },
        depthOfField: {
          ...baseSettings.depthOfField,
          ...parsed.panelSettings?.depthOfField,
        },
        colorGrading: {
          ...baseSettings.colorGrading,
          ...parsed.panelSettings?.colorGrading,
        },
        motionBlur: {
          ...baseSettings.motionBlur,
          ...parsed.panelSettings?.motionBlur,
        },
        fog: {
          ...baseSettings.fog,
          ...parsed.panelSettings?.fog,
        },
        environment: {
          ...baseSettings.environment,
          ...parsed.panelSettings?.environment,
        },
        globalIllumination: {
          ...baseSettings.globalIllumination,
          ...parsed.panelSettings?.globalIllumination,
          keyLightAzimuthDeg:
            parsed.panelSettings?.globalIllumination?.keyLightAzimuthDeg ??
            legacyKeyLightAzimuthDeg ??
            baseSettings.globalIllumination.keyLightAzimuthDeg,
          keyLightElevationDeg:
            parsed.panelSettings?.globalIllumination?.keyLightElevationDeg ??
            legacyKeyLightElevationDeg ??
            baseSettings.globalIllumination.keyLightElevationDeg,
        },
        visibility: {
          ...baseSettings.visibility,
          ...parsed.panelSettings?.visibility,
        },
        performance: {
          ...baseSettings.performance,
          ...parsed.panelSettings?.performance,
        },
      };
      });
    }
    if (parsed.sliderBounds) {
      setSliderBounds((current: Record<string, SliderBounds>) => {
        const next: Record<string, SliderBounds> = resetSliderBounds
          ? { ...DEFAULT_SLIDER_BOUNDS }
          : { ...current };
        for (const [key, defaultBounds] of Object.entries(DEFAULT_SLIDER_BOUNDS)) {
          const incoming = parsed.sliderBounds?.[key];
          if (!incoming) {
            continue;
          }
          next[key] = sanitizeBounds(incoming, defaultBounds);
        }
        return next;
      });
    }
    if (parsed.camera) {
      // Imported settings should not animate the camera in from the
      // previous pose — surface a `snap: true` flag so the host applies
      // the new pose immediately.
      onCameraChange?.({ ...parsed.camera, snap: true });
    }
  }, [availableDebugViews, onCameraChange, updatePanelSettings]);

  const importSettings = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseSettingsPayloadJson(String(reader.result ?? '{}'));
        applyImportedSettings(parsed);
      } catch (error: unknown) {
        console.warn('Failed to import settings JSON.', error);
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }, [applyImportedSettings]);

  useEffect(() => {
    if (!autoImportSettingsUrl) {
      return;
    }
    const requestId = autoImportRequestIdRef.current + 1;
    autoImportRequestIdRef.current = requestId;
    const abortController = new AbortController();
    setDebugView('off');
    setPanelSettings(createDefaultPanelSettings());
    setSliderBounds({ ...DEFAULT_SLIDER_BOUNDS });

    const fetchAndParse = async (url: string, cache: RequestCache): Promise<Partial<SettingsPayload> | null> => {
      const response = await fetch(url, {
        cache,
        signal: abortController.signal,
      });
      if (!response.ok) {
        throw new Error(`Settings import failed (${response.status}) for ${url}`);
      }
      return response.json() as Promise<Partial<SettingsPayload>>;
    };

    void (async () => {
      let parsed: Partial<SettingsPayload> | null = null;
      try {
        parsed = await fetchAndParse(autoImportSettingsUrl, 'no-store');
      } catch {
        try {
          const retrySeparator = autoImportSettingsUrl.includes('?') ? '&' : '?';
          const retryUrl = `${autoImportSettingsUrl}${retrySeparator}retry=${Date.now()}`;
          parsed = await fetchAndParse(retryUrl, 'reload');
        } catch {
          // Give up; keep defaults.
        }
      }

      if (!parsed) {
        if (!abortController.signal.aborted) {
          console.warn('Renderer HUD auto-import failed. Keeping defaults.', {
            requestedUrl: autoImportSettingsUrl,
          });
        }
        return;
      }

      if (abortController.signal.aborted || autoImportRequestIdRef.current !== requestId || !parsed) {
        return;
      }

      applyImportedSettings(parsed, {
        resetPanelSettings: true,
        resetSliderBounds: true,
      });
    })();

    return () => {
      abortController.abort();
    };
  }, [applyImportedSettings, autoImportSettingsUrl]);

  const computedRendererConfig = useMemo(() => {
    const effectiveReflectionMode: ReflectionMode = panelSettings.reflections.mode;

    return createRendererConfig('custom', {
      clustered: {
        ...panelSettings.clustered,
        debugView,
      },
      lights: {
        maxPointLights: Math.max(1, Math.round(panelSettings.lights.maxPointLights)),
        maxSpotLights: Math.max(0, Math.round(panelSettings.lights.maxSpotLights)),
        maxDirectionalLights: Math.max(0, Math.round(panelSettings.lights.maxDirectionalLights)),
        maxAreaLights: Math.max(0, Math.round(panelSettings.lights.maxAreaLights)),
      },
      shadows: {
        ...panelSettings.shadows,
      },
      ambientOcclusion: panelSettings.ambientOcclusion,
      bloom: panelSettings.bloom,
      emissiveEffects: {
        enabled: panelSettings.emissiveEffects.enabled,
        trailLength: clamp(panelSettings.emissiveEffects.trailLength, 0, 0.9995),
        blur: clamp(panelSettings.emissiveEffects.blur, 0, 4),
        boost: clamp(panelSettings.emissiveEffects.boost, 0, 30),
        lightShafts: {
          enabled: panelSettings.emissiveEffects.enabled && panelSettings.emissiveEffects.lightShafts.enabled,
          intensity: Math.max(0, panelSettings.emissiveEffects.lightShafts.intensity),
          decay: clamp(panelSettings.emissiveEffects.lightShafts.decay, 0, 1),
          sampleCount: Math.max(1, Math.round(panelSettings.emissiveEffects.lightShafts.sampleCount)),
          threshold: Math.max(0, panelSettings.emissiveEffects.lightShafts.threshold),
        },
      },
      reflections: {
        ...panelSettings.reflections,
        mode: effectiveReflectionMode,
        edgeFadeStart: clamp(panelSettings.reflections.edgeFadeStart, 0, 0.999),
        edgeFadeEnd: clamp(
          panelSettings.reflections.edgeFadeEnd,
          clamp(panelSettings.reflections.edgeFadeStart, 0, 0.999) + 0.001,
          1,
        ),
        probe: {
          ...panelSettings.reflections.probe,
          enabled: effectiveReflectionMode === 'probe',
        },
      },
      antiAliasing: {
        mode: panelSettings.antiAliasing.mode,
      },
      depthOfField: panelSettings.depthOfField,
      colorGrading: panelSettings.colorGrading,
      motionBlur: panelSettings.motionBlur,
      globalIllumination: {
        keyLightEnabled: panelSettings.globalIllumination.keyLightEnabled,
        keyLightAzimuthDeg: clamp(panelSettings.globalIllumination.keyLightAzimuthDeg, -180, 180),
        keyLightElevationDeg: clamp(panelSettings.globalIllumination.keyLightElevationDeg, -89, 89),
        keyLightSourceVisible: panelSettings.globalIllumination.keyLightSourceVisible,
        keyLightSourceEmissive: panelSettings.globalIllumination.keyLightSourceEmissive,
        keyLightSourceRadius: clamp(panelSettings.globalIllumination.keyLightSourceRadius, 0.01, 1),
        keyLightSourceEdgeSoftness: clamp(panelSettings.globalIllumination.keyLightSourceEdgeSoftness, 0, 1),
        keyLightIntensity: Math.max(0, panelSettings.globalIllumination.keyLightIntensity),
        keyLightColor: [
          clamp(panelSettings.globalIllumination.keyLightColor[0], 0, 1),
          clamp(panelSettings.globalIllumination.keyLightColor[1], 0, 1),
          clamp(panelSettings.globalIllumination.keyLightColor[2], 0, 1),
        ],
        fillLightStrength: Math.max(0, panelSettings.globalIllumination.fillLightStrength),
        ambientStrength: Math.max(0, panelSettings.globalIllumination.ambientStrength),
        environmentSpecularStrength: Math.max(0, panelSettings.globalIllumination.environmentSpecularStrength),
        shadowMinVisibility: clamp(panelSettings.globalIllumination.shadowMinVisibility, 0, 1),
      },
      fog: {
        ...panelSettings.fog,
        startDistance: Math.min(panelSettings.fog.startDistance, panelSettings.fog.endDistance - 0.1),
        endDistance: Math.max(panelSettings.fog.endDistance, panelSettings.fog.startDistance + 0.1),
      },
      environment: {
        ...panelSettings.environment,
        skyEnabled: Boolean(panelSettings.environment.skyEnabled),
        horizonBlendStart: Math.min(panelSettings.environment.horizonBlendStart, panelSettings.environment.horizonBlendEnd - 0.001),
        horizonBlendEnd: Math.max(panelSettings.environment.horizonBlendEnd, panelSettings.environment.horizonBlendStart + 0.001),
        horizonFogInfluence: clamp(panelSettings.environment.horizonFogInfluence, 0, 1),
        groundLift: Math.max(0, panelSettings.environment.groundLift),
        skyColorAboveHorizon: [
          clamp(panelSettings.environment.skyColorAboveHorizon[0], 0, 1),
          clamp(panelSettings.environment.skyColorAboveHorizon[1], 0, 1),
          clamp(panelSettings.environment.skyColorAboveHorizon[2], 0, 1),
        ],
        skyColorBelowHorizon: [
          clamp(panelSettings.environment.skyColorBelowHorizon[0], 0, 1),
          clamp(panelSettings.environment.skyColorBelowHorizon[1], 0, 1),
          clamp(panelSettings.environment.skyColorBelowHorizon[2], 0, 1),
        ],
        horizonFogColor: [
          clamp(panelSettings.environment.horizonFogColor[0], 0, 1),
          clamp(panelSettings.environment.horizonFogColor[1], 0, 1),
          clamp(panelSettings.environment.horizonFogColor[2], 0, 1),
        ],
      },
      visibility: panelSettings.visibility,
      performance: {
        vsync: Boolean(panelSettings.performance.vsync),
        targetFps: clampInt(panelSettings.performance.targetFps, 5, 240),
        lod: {
          enabled: Boolean(panelSettings.performance.lod.enabled),
          qualityPreset: panelSettings.performance.lod.qualityPreset,
          instanceDensity: clamp(panelSettings.performance.lod.instanceDensity, 0, 1),
          tessellationFactor: clamp(panelSettings.performance.lod.tessellationFactor, 0.25, 1),
          shadowDistanceMultiplier: clamp(panelSettings.performance.lod.shadowDistanceMultiplier, 0.25, 2),
          maxTextureSize: panelSettings.performance.lod.maxTextureSize,
          mipLodBias: clamp(panelSettings.performance.lod.mipLodBias, -2, 4),
          maxAnisotropy: panelSettings.performance.lod.maxAnisotropy,
          preferCompressedTextures: Boolean(panelSettings.performance.lod.preferCompressedTextures),
          allowedCompressedFormats: [...panelSettings.performance.lod.allowedCompressedFormats],
          renderScale: clamp(panelSettings.performance.lod.renderScale, 0.25, 1),
        },
      },
    });
  }, [debugView, panelSettings]);

  const effectiveReflectionMode: ReflectionMode = panelSettings.reflections.mode;
  const probeControlsDisabled = effectiveReflectionMode !== 'probe';
  const reflectionEdgeControlsDisabled = effectiveReflectionMode === 'none';

  useEffect(() => {
    onRendererConfigChange(computedRendererConfig);
  }, [computedRendererConfig, onRendererConfigChange]);

  useEffect(() => {
    if (!availableDebugViews.includes(debugView)) {
      setDebugView('off');
    }
  }, [availableDebugViews, debugView]);

  const exportDisclosure = useCallback(async (label: string) => {
    switch (label) {
      case 'Ambient Occlusion':
        await exportPanelSettingsPath(['ambientOcclusion'], panelSettings.ambientOcclusion, 'ambient-occlusion');
        return;
      case 'Anti-Aliasing':
        await exportPanelSettingsPath(['antiAliasing'], panelSettings.antiAliasing, 'anti-aliasing');
        return;
      case 'Bloom':
        await exportPanelSettingsPath(['bloom'], panelSettings.bloom, 'bloom');
        return;
      case 'Camera':
        await saveJsonPayload(
          {
            camera: {
              position: cameraTelemetry.location,
              forward: cameraTelemetry.forward,
              fovDegrees: cameraTelemetry.fovDegrees,
              positionInterpolationSpeed: cameraTelemetry.positionInterpolationSpeed,
              forwardInterpolationSpeed: cameraTelemetry.forwardInterpolationSpeed,
            },
          },
          'stunner-camera.json',
        );
        return;
      case 'Clustering':
        await exportPanelSettingsPath(['clustered'], panelSettings.clustered, 'clustering');
        return;
      case 'Depth of Field':
        await exportPanelSettingsPath(['depthOfField'], panelSettings.depthOfField, 'depth-of-field');
        return;
      case 'Emissive Effects':
        await exportPanelSettingsPath(['emissiveEffects'], panelSettings.emissiveEffects, 'emissive-effects');
        return;
      case 'Light Shafts':
        await exportPanelSettingsPath(['emissiveEffects', 'lightShafts'], panelSettings.emissiveEffects.lightShafts, 'light-shafts');
        return;
      case 'Environment':
      case 'Horizon Shape':
      case 'Sky Above Horizon':
      case 'Sky Below Horizon':
      case 'Horizon Fog Color':
        await exportPanelSettingsPath(['environment'], panelSettings.environment, 'environment');
        return;
      case 'Fog':
        await exportPanelSettingsPath(['fog'], panelSettings.fog, 'fog');
        return;
      case 'Frustum Culling':
        await exportPanelSettingsPath(['visibility'], panelSettings.visibility, 'visibility');
        return;
      case 'Global Illumination':
        await exportPanelSettingsPath(['globalIllumination'], panelSettings.globalIllumination, 'global-illumination');
        return;
      case 'Key Light':
        await saveJsonPayload({
          panelSettings: {
            globalIllumination: {
              keyLightEnabled: panelSettings.globalIllumination.keyLightEnabled,
              keyLightAzimuthDeg: panelSettings.globalIllumination.keyLightAzimuthDeg,
              keyLightElevationDeg: panelSettings.globalIllumination.keyLightElevationDeg,
              keyLightSourceVisible: panelSettings.globalIllumination.keyLightSourceVisible,
              keyLightSourceEmissive: panelSettings.globalIllumination.keyLightSourceEmissive,
              keyLightSourceRadius: panelSettings.globalIllumination.keyLightSourceRadius,
              keyLightSourceEdgeSoftness: panelSettings.globalIllumination.keyLightSourceEdgeSoftness,
              keyLightIntensity: panelSettings.globalIllumination.keyLightIntensity,
              keyLightColor: panelSettings.globalIllumination.keyLightColor,
            },
          },
        }, 'stunner-key-light.json');
        return;
      case 'Color':
        await exportPanelSettingsPath(['globalIllumination', 'keyLightColor'], panelSettings.globalIllumination.keyLightColor, 'key-light-color');
        return;
      case 'Grading':
        await exportPanelSettingsPath(['colorGrading'], panelSettings.colorGrading, 'grading');
        return;
      case 'Lights':
        await exportPanelSettingsPath(['lights'], panelSettings.lights, 'lights');
        return;
      case 'Motion Blur':
        await exportPanelSettingsPath(['motionBlur'], panelSettings.motionBlur, 'motion-blur');
        return;
      case 'Performance':
        await exportPanelSettingsPath(['performance'], panelSettings.performance, 'performance');
        return;
      case 'Reflections':
        await exportPanelSettingsPath(['reflections'], panelSettings.reflections, 'reflections');
        return;
      case 'Shadows':
      case 'Shared':
      case 'Directional':
      case 'Point':
      case 'Spot':
      case 'Area':
        await exportPanelSettingsPath(['shadows'], panelSettings.shadows, 'shadows');
        return;
      default:
        return;
    }
  }, [cameraTelemetry, exportPanelSettingsPath, panelSettings, saveJsonPayload]);

  return (
    <aside className="settings-hud" aria-label="Renderer settings controls">
      <div className="hud-title-row">
        <h1>
          Stunner
          {version ? <span className="hud-title-version">v{version}</span> : null}
        </h1>
        <ExportIconButton onClick={() => { void exportSettings(); }} title="Export all settings" />
      </div>

      <dl>
        <div>
          <dt>FPS (Present / Tick)</dt>
          <dd>{`${perfTelemetry.presentedFps.toFixed(1)} / ${perfTelemetry.fps.toFixed(1)}`}</dd>
        </div>
        <div>
          <dt>Resolution</dt>
          <dd>
            {perfTelemetry.canvasWidthPx !== null && perfTelemetry.canvasHeightPx !== null
              ? `${perfTelemetry.canvasWidthPx} \u00d7 ${perfTelemetry.canvasHeightPx}`
              : '\u2014'}
          </dd>
        </div>
        <div>
          <dt>CPU Usage / Memory</dt>
          <dd>{`${formatPercent(perfTelemetry.cpuUsagePercent)} / ${formatMegabytes(perfTelemetry.cpuMemoryMb)}`}</dd>
        </div>
        <div>
          <dt>GPU Usage / Memory</dt>
          <dd>{`${formatPercent(perfTelemetry.gpuUsagePercent)} / ${formatMegabytes(perfTelemetry.gpuMemoryMb)}`}</dd>
        </div>
      </dl>

      <div className="control-group">
        <label htmlFor="debug-view">Debug View</label>
        <select
          id="debug-view"
          name="debug-view"
          value={debugView}
          onChange={(event) => {
            const nextDebugView = event.target.value as DebugView;
            if (!availableDebugViews.includes(nextDebugView)) {
              return;
            }
            setDebugView(nextDebugView);
          }}
        >
          {availableDebugViews.map((view: DebugView) => (
            <option key={view} value={view}>
              {view}
            </option>
          ))}
        </select>
      </div>

      <div className="hud-actions">
        <button type="button" onClick={() => fileInputRef.current?.click()}>Import Settings</button>
        <input
          id="import-settings-file"
          name="import-settings-file"
          ref={fileInputRef}
          type="file"
          accept="application/json"
          onChange={importSettings}
          className="visually-hidden"
        />
      </div>

      <details className="hud-disclosure">
        <DisclosureSummary label="Ambient Occlusion" onExport={() => { void exportDisclosure('Ambient Occlusion'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox"
              checked={panelSettings.ambientOcclusion.enabled}
              onChange={(event) => updatePanelSettings((current) => ({
                ...current,
                ambientOcclusion: {
                  ...current.ambientOcclusion,
                  enabled: event.target.checked,
                },
              }))}
              title="Enable or disable ambient occlusion."
            />
            <span title="Enable or disable ambient occlusion.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.ambientOcclusion.enabled}>
            <ExportableSelectControl
              onExportSelect={exportSliderById}
              id="ao-quality"
              label="Quality"
              value={panelSettings.ambientOcclusion.quality}
              options={AO_QUALITIES.map((quality) => ({ value: quality, label: quality }))}
              onValueChange={(value) => {
                if (!AO_QUALITIES.includes(value as AmbientOcclusionConfig['quality'])) {
                  return;
                }
                updatePanelSettings((current) => ({
                  ...current,
                  ambientOcclusion: {
                    ...current.ambientOcclusion,
                    quality: value as AmbientOcclusionConfig['quality'],
                  },
                }));
              }}
            />
            <ExportableSliderControl onExportSlider={exportSliderById} id="ao-samples" label="Sample Count" value={panelSettings.ambientOcclusion.sampleCount} bounds={sliderBounds.aoSampleCount} onBoundsChange={(side, value) => setBoundsValue('aoSampleCount', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, ambientOcclusion: { ...current.ambientOcclusion, sampleCount: Math.max(1, Math.round(value)) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="ao-radius" label="Radius" value={panelSettings.ambientOcclusion.radius} bounds={sliderBounds.aoRadius} onBoundsChange={(side, value) => setBoundsValue('aoRadius', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, ambientOcclusion: { ...current.ambientOcclusion, radius: Math.max(0.001, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="ao-intensity" label="Intensity" value={panelSettings.ambientOcclusion.intensity} bounds={sliderBounds.aoIntensity} onBoundsChange={(side, value) => setBoundsValue('aoIntensity', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, ambientOcclusion: { ...current.ambientOcclusion, intensity: Math.max(0, value) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Anti-Aliasing" onExport={() => { void exportDisclosure('Anti-Aliasing'); }} />
        <div className="disclosure-content">
          <ExportableSelectControl
            onExportSelect={exportSliderById}
            id="anti-aliasing-mode"
            label="Mode"
            value={panelSettings.antiAliasing.mode}
            options={ANTI_ALIASING_MODES.map((mode) => ({
              value: mode,
              label: mode,
            }))}
            onValueChange={(value) => {
              if (!ANTI_ALIASING_MODES.includes(value as AntiAliasingConfig['mode'])) {
                return;
              }
              updatePanelSettings((current) => ({
                ...current,
                antiAliasing: {
                  ...current.antiAliasing,
                  mode: value as AntiAliasingConfig['mode'],
                },
              }));
            }}
          />
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Bloom" onExport={() => { void exportDisclosure('Bloom'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.bloom.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, bloom: { ...current.bloom, enabled: event.target.checked } }))} title="Enable or disable bloom effect." />
            <span title="Enable or disable bloom effect.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.bloom.enabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="bloom-threshold" label="Threshold" value={panelSettings.bloom.threshold} bounds={sliderBounds.bloomThreshold} onBoundsChange={(side, value) => setBoundsValue('bloomThreshold', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, bloom: { ...current.bloom, threshold: value } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="bloom-knee" label="Knee" value={panelSettings.bloom.knee} bounds={sliderBounds.bloomKnee} onBoundsChange={(side, value) => setBoundsValue('bloomKnee', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, bloom: { ...current.bloom, knee: value } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="bloom-intensity" label="Intensity" value={panelSettings.bloom.intensity} bounds={sliderBounds.bloomIntensity} onBoundsChange={(side, value) => setBoundsValue('bloomIntensity', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, bloom: { ...current.bloom, intensity: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="bloom-mips" label="Iterations" value={panelSettings.bloom.mipCount} bounds={sliderBounds.bloomMipCount} onBoundsChange={(side, value) => setBoundsValue('bloomMipCount', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, bloom: { ...current.bloom, mipCount: Math.max(1, Math.round(value)) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Camera" onExport={() => { void exportDisclosure('Camera'); }} />
        <div className="disclosure-content">
          <Vec3FieldControl
            id="camera-position"
            label="Position"
            value={cameraTelemetry.location}
            onCommit={(next) => {
              onCameraChange?.({ position: next });
            }}
          />
          <Vec3FieldControl
            id="camera-forward"
            label="Forward"
            value={cameraTelemetry.forward}
            onCommit={(next) => {
              onCameraChange?.({ forward: next });
            }}
          />
          <ExportableSliderControl
            onExportSlider={exportSliderById}
            id="camera-fov"
            label="Vertical FOV"

            value={cameraTelemetry.fovDegrees}
            bounds={sliderBounds.cameraFovDegrees}
            onBoundsChange={(side, value) => setBoundsValue('cameraFovDegrees', side, value)}
            onValueChange={(value) => {
              const clamped = Math.max(
                sliderBounds.cameraFovDegrees.min,
                Math.min(sliderBounds.cameraFovDegrees.max, value),
              );
              onCameraChange?.({ fovDegrees: clamped });
            }}
          />
          <ExportableSliderControl
            onExportSlider={exportSliderById}
            id="camera-position-interpolation"
            label="Position interpolation speed (1 = snap)"
            value={cameraTelemetry.positionInterpolationSpeed}
            bounds={sliderBounds.cameraPositionInterpolationSpeed}
            onBoundsChange={(side, value) => setBoundsValue('cameraPositionInterpolationSpeed', side, value)}
            onValueChange={(value) => {
              const clamped = Math.max(
                sliderBounds.cameraPositionInterpolationSpeed.min,
                Math.min(sliderBounds.cameraPositionInterpolationSpeed.max, value),
              );
              onCameraChange?.({ positionInterpolationSpeed: clamped });
            }}
          />
          <ExportableSliderControl
            onExportSlider={exportSliderById}
            id="camera-forward-interpolation"
            label="Forward interpolation speed (1 = snap)"
            value={cameraTelemetry.forwardInterpolationSpeed}
            bounds={sliderBounds.cameraForwardInterpolationSpeed}
            onBoundsChange={(side, value) => setBoundsValue('cameraForwardInterpolationSpeed', side, value)}
            onValueChange={(value) => {
              const clamped = Math.max(
                sliderBounds.cameraForwardInterpolationSpeed.min,
                Math.min(sliderBounds.cameraForwardInterpolationSpeed.max, value),
              );
              onCameraChange?.({ forwardInterpolationSpeed: clamped });
            }}
          />
          <ExportableSliderControl
            onExportSlider={exportSliderById}
            id="camera-position-interpolation-threshold"
            label="Position snap threshold"
            value={cameraTelemetry.positionInterpolationDistanceThreshold}
            bounds={sliderBounds.cameraPositionInterpolationDistanceThreshold}
            onBoundsChange={(side, value) => setBoundsValue('cameraPositionInterpolationDistanceThreshold', side, value)}
            onValueChange={(value) => {
              const clamped = Math.max(
                sliderBounds.cameraPositionInterpolationDistanceThreshold.min,
                Math.min(sliderBounds.cameraPositionInterpolationDistanceThreshold.max, value),
              );
              onCameraChange?.({ positionInterpolationDistanceThreshold: clamped });
            }}
          />
          <ExportableSliderControl
            onExportSlider={exportSliderById}
            id="camera-forward-interpolation-threshold"
            label="Forward snap threshold"
            value={cameraTelemetry.forwardInterpolationDistanceThreshold}
            bounds={sliderBounds.cameraForwardInterpolationDistanceThreshold}
            onBoundsChange={(side, value) => setBoundsValue('cameraForwardInterpolationDistanceThreshold', side, value)}
            onValueChange={(value) => {
              const clamped = Math.max(
                sliderBounds.cameraForwardInterpolationDistanceThreshold.min,
                Math.min(sliderBounds.cameraForwardInterpolationDistanceThreshold.max, value),
              );
              onCameraChange?.({ forwardInterpolationDistanceThreshold: clamped });
            }}
          />
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Clustering" onExport={() => { void exportDisclosure('Clustering'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.clustered.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, clustered: { ...current.clustered, enabled: event.target.checked } }))} title="Enable or disable clustered lighting." />
            <span title="Enable or disable clustered lighting.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.clustered.enabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="clustered-tile-size-x" label="Tile Size X" value={panelSettings.clustered.tileSizeX} bounds={sliderBounds.clusteredTileSizeX} onBoundsChange={(side, value) => setBoundsValue('clusteredTileSizeX', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, clustered: { ...current.clustered, tileSizeX: Math.max(1, Math.round(value)) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="clustered-tile-size-y" label="Tile Size Y" value={panelSettings.clustered.tileSizeY} bounds={sliderBounds.clusteredTileSizeY} onBoundsChange={(side, value) => setBoundsValue('clusteredTileSizeY', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, clustered: { ...current.clustered, tileSizeY: Math.max(1, Math.round(value)) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="clustered-z-slices" label="Z Slices" value={panelSettings.clustered.zSlices} bounds={sliderBounds.clusteredZSlices} onBoundsChange={(side, value) => setBoundsValue('clusteredZSlices', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, clustered: { ...current.clustered, zSlices: Math.max(1, Math.round(value)) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="clustered-max-lights" label="Max Lights Per Cluster" value={panelSettings.clustered.maxLightsPerCluster} bounds={sliderBounds.clusteredMaxLightsPerCluster} onBoundsChange={(side, value) => setBoundsValue('clusteredMaxLightsPerCluster', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, clustered: { ...current.clustered, maxLightsPerCluster: Math.max(1, Math.round(value)) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Depth of Field" onExport={() => { void exportDisclosure('Depth of Field'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.depthOfField.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, depthOfField: { ...current.depthOfField, enabled: event.target.checked } }))} title="Enable or disable depth of field." />
            <span title="Enable or disable depth of field.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.depthOfField.enabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="dof-focus-distance" label="Focus Distance" value={panelSettings.depthOfField.focusDistance} bounds={sliderBounds.dofFocusDistance} onBoundsChange={(side, value) => setBoundsValue('dofFocusDistance', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, depthOfField: { ...current.depthOfField, focusDistance: Math.max(0.001, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="dof-focus-range" label="Focus Range" value={panelSettings.depthOfField.focusRange} bounds={sliderBounds.dofFocusRange} onBoundsChange={(side, value) => setBoundsValue('dofFocusRange', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, depthOfField: { ...current.depthOfField, focusRange: Math.max(0.001, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="dof-aperture" label="Aperture" value={panelSettings.depthOfField.aperture} bounds={sliderBounds.dofAperture} onBoundsChange={(side, value) => setBoundsValue('dofAperture', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, depthOfField: { ...current.depthOfField, aperture: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="dof-max-coc" label="Max CoC" value={panelSettings.depthOfField.maxCoC} bounds={sliderBounds.dofMaxCoC} onBoundsChange={(side, value) => setBoundsValue('dofMaxCoC', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, depthOfField: { ...current.depthOfField, maxCoC: Math.max(0, value) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Emissive Effects" onExport={() => { void exportDisclosure('Emissive Effects'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.emissiveEffects.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, enabled: event.target.checked } }))} title="Enable or disable emissive effects." />
            <span title="Enable or disable emissive effects.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.emissiveEffects.enabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="emissive-effects-trail-length" label="Trail Length" value={panelSettings.emissiveEffects.trailLength} bounds={sliderBounds.emissiveEffectsTrailLength} onBoundsChange={(side, value) => setBoundsValue('emissiveEffectsTrailLength', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, trailLength: clamp(value, 0, 0.9995) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="emissive-effects-blur" label="Blur" value={panelSettings.emissiveEffects.blur} bounds={sliderBounds.emissiveEffectsBlur} onBoundsChange={(side, value) => setBoundsValue('emissiveEffectsBlur', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, blur: clamp(value, 0, 4) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="emissive-effects-boost" label="Boost" value={panelSettings.emissiveEffects.boost} bounds={sliderBounds.emissiveEffectsBoost} onBoundsChange={(side, value) => setBoundsValue('emissiveEffectsBoost', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, boost: clamp(value, 0, 30) } }))} />
            <details className="hud-sub-disclosure">
              <DisclosureSummary label="Light Shafts" onExport={() => { void exportDisclosure('Light Shafts'); }} />
              <div className="sub-disclosure-content">
                <label className="checkbox-row">
                  <input name="hud-toggle" type="checkbox" checked={panelSettings.emissiveEffects.lightShafts.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, lightShafts: { ...current.emissiveEffects.lightShafts, enabled: event.target.checked } } }))} title="Enable or disable light shafts (god rays)." />
                  <span title="Enable or disable light shafts (god rays).">Enabled</span>
                </label>
                <ExportableSliderControl onExportSlider={exportSliderById} id="light-shafts-intensity" label="Intensity" value={panelSettings.emissiveEffects.lightShafts.intensity} bounds={sliderBounds.lightShaftsIntensity} onBoundsChange={(side, value) => setBoundsValue('lightShaftsIntensity', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, lightShafts: { ...current.emissiveEffects.lightShafts, intensity: Math.max(0, value) } } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="light-shafts-decay" label="Decay" value={panelSettings.emissiveEffects.lightShafts.decay} bounds={sliderBounds.lightShaftsDecay} onBoundsChange={(side, value) => setBoundsValue('lightShaftsDecay', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, lightShafts: { ...current.emissiveEffects.lightShafts, decay: clamp(value, 0, 1) } } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="light-shafts-samples" label="Radial Samples" value={panelSettings.emissiveEffects.lightShafts.sampleCount} bounds={sliderBounds.lightShaftsSampleCount} onBoundsChange={(side, value) => setBoundsValue('lightShaftsSampleCount', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, lightShafts: { ...current.emissiveEffects.lightShafts, sampleCount: Math.max(1, Math.round(value)) } } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="light-shafts-threshold" label="Source Threshold" value={panelSettings.emissiveEffects.lightShafts.threshold} bounds={sliderBounds.lightShaftsThreshold} onBoundsChange={(side, value) => setBoundsValue('lightShaftsThreshold', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, emissiveEffects: { ...current.emissiveEffects, lightShafts: { ...current.emissiveEffects.lightShafts, threshold: Math.max(0, value) } } }))} />
              </div>
            </details>
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Environment" onExport={() => { void exportDisclosure('Environment'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox"
              checked={panelSettings.environment.skyEnabled}
              onChange={(event) => updatePanelSettings((current) => ({
                ...current,
                environment: {
                  ...current.environment,
                  skyEnabled: event.target.checked,
                },
              }))}
              title="Enable or disable sky/environment rendering."
            />
            <span title="Enable or disable sky/environment rendering.">Enabled</span>
          </label>

          <fieldset className="capability-fieldset" disabled={!panelSettings.environment.skyEnabled}>
          <details className="hud-sub-disclosure">
            <DisclosureSummary label="Horizon Shape" onExport={() => { void exportDisclosure('Horizon Shape'); }} />
            <div className="sub-disclosure-content">
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="env-horizon-blend-start"
                label="Horizon Blend Start"
                value={panelSettings.environment.horizonBlendStart}
                bounds={sliderBounds.envHorizonBlendStart}
                onBoundsChange={(side, value) => setBoundsValue('envHorizonBlendStart', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  environment: {
                    ...current.environment,
                    horizonBlendStart: Math.min(value, current.environment.horizonBlendEnd - 0.001),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="env-horizon-blend-end"
                label="Horizon Blend End"
                value={panelSettings.environment.horizonBlendEnd}
                bounds={sliderBounds.envHorizonBlendEnd}
                onBoundsChange={(side, value) => setBoundsValue('envHorizonBlendEnd', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  environment: {
                    ...current.environment,
                    horizonBlendEnd: Math.max(value, current.environment.horizonBlendStart + 0.001),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="env-horizon-fog"
                label="Horizon Fog Influence"
                value={panelSettings.environment.horizonFogInfluence}
                bounds={sliderBounds.envHorizonFogInfluence}
                onBoundsChange={(side, value) => setBoundsValue('envHorizonFogInfluence', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  environment: {
                    ...current.environment,
                    horizonFogInfluence: clamp(value, 0, 1),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="env-ground-lift"
                label="Ground Lift"
                value={panelSettings.environment.groundLift}
                bounds={sliderBounds.envGroundLift}
                onBoundsChange={(side, value) => setBoundsValue('envGroundLift', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  environment: {
                    ...current.environment,
                    groundLift: Math.max(0, value),
                  },
                }))}
              />
            </div>
          </details>

          <details className="hud-sub-disclosure">
            <DisclosureSummary label="Sky Above Horizon" onExport={() => { void exportDisclosure('Sky Above Horizon'); }} />
            <div className="sub-disclosure-content">
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-sky-above-r" label="R" value={panelSettings.environment.skyColorAboveHorizon[0]} bounds={sliderBounds.envSkyAboveR} onBoundsChange={(side, value) => setBoundsValue('envSkyAboveR', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, skyColorAboveHorizon: [clamp(value, 0, 1), current.environment.skyColorAboveHorizon[1], current.environment.skyColorAboveHorizon[2]] } }))} />
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-sky-above-g" label="G" value={panelSettings.environment.skyColorAboveHorizon[1]} bounds={sliderBounds.envSkyAboveG} onBoundsChange={(side, value) => setBoundsValue('envSkyAboveG', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, skyColorAboveHorizon: [current.environment.skyColorAboveHorizon[0], clamp(value, 0, 1), current.environment.skyColorAboveHorizon[2]] } }))} />
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-sky-above-b" label="B" value={panelSettings.environment.skyColorAboveHorizon[2]} bounds={sliderBounds.envSkyAboveB} onBoundsChange={(side, value) => setBoundsValue('envSkyAboveB', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, skyColorAboveHorizon: [current.environment.skyColorAboveHorizon[0], current.environment.skyColorAboveHorizon[1], clamp(value, 0, 1)] } }))} />
            </div>
          </details>

          <details className="hud-sub-disclosure">
            <DisclosureSummary label="Sky Below Horizon" onExport={() => { void exportDisclosure('Sky Below Horizon'); }} />
            <div className="sub-disclosure-content">
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-sky-below-r" label="R" value={panelSettings.environment.skyColorBelowHorizon[0]} bounds={sliderBounds.envSkyBelowR} onBoundsChange={(side, value) => setBoundsValue('envSkyBelowR', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, skyColorBelowHorizon: [clamp(value, 0, 1), current.environment.skyColorBelowHorizon[1], current.environment.skyColorBelowHorizon[2]] } }))} />
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-sky-below-g" label="G" value={panelSettings.environment.skyColorBelowHorizon[1]} bounds={sliderBounds.envSkyBelowG} onBoundsChange={(side, value) => setBoundsValue('envSkyBelowG', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, skyColorBelowHorizon: [current.environment.skyColorBelowHorizon[0], clamp(value, 0, 1), current.environment.skyColorBelowHorizon[2]] } }))} />
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-sky-below-b" label="B" value={panelSettings.environment.skyColorBelowHorizon[2]} bounds={sliderBounds.envSkyBelowB} onBoundsChange={(side, value) => setBoundsValue('envSkyBelowB', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, skyColorBelowHorizon: [current.environment.skyColorBelowHorizon[0], current.environment.skyColorBelowHorizon[1], clamp(value, 0, 1)] } }))} />
            </div>
          </details>

          <details className="hud-sub-disclosure">
            <DisclosureSummary label="Horizon Fog Color" onExport={() => { void exportDisclosure('Horizon Fog Color'); }} />
            <div className="sub-disclosure-content">
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-fog-r" label="R" value={panelSettings.environment.horizonFogColor[0]} bounds={sliderBounds.envFogR} onBoundsChange={(side, value) => setBoundsValue('envFogR', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, horizonFogColor: [clamp(value, 0, 1), current.environment.horizonFogColor[1], current.environment.horizonFogColor[2]] } }))} />
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-fog-g" label="G" value={panelSettings.environment.horizonFogColor[1]} bounds={sliderBounds.envFogG} onBoundsChange={(side, value) => setBoundsValue('envFogG', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, horizonFogColor: [current.environment.horizonFogColor[0], clamp(value, 0, 1), current.environment.horizonFogColor[2]] } }))} />
              <ExportableSliderControl onExportSlider={exportSliderById} id="env-fog-b" label="B" value={panelSettings.environment.horizonFogColor[2]} bounds={sliderBounds.envFogB} onBoundsChange={(side, value) => setBoundsValue('envFogB', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, environment: { ...current.environment, horizonFogColor: [current.environment.horizonFogColor[0], current.environment.horizonFogColor[1], clamp(value, 0, 1)] } }))} />
            </div>
          </details>
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Fog" onExport={() => { void exportDisclosure('Fog'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.fog.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, enabled: event.target.checked } }))} title="Enable or disable fog." />
            <span title="Enable or disable fog.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.fog.enabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-color-r" label="Color R" value={panelSettings.fog.color[0]} bounds={sliderBounds.fogColorR} onBoundsChange={(side, value) => setBoundsValue('fogColorR', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, color: [clamp(value, 0, 1), current.fog.color[1], current.fog.color[2]] } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-color-g" label="Color G" value={panelSettings.fog.color[1]} bounds={sliderBounds.fogColorG} onBoundsChange={(side, value) => setBoundsValue('fogColorG', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, color: [current.fog.color[0], clamp(value, 0, 1), current.fog.color[2]] } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-color-b" label="Color B" value={panelSettings.fog.color[2]} bounds={sliderBounds.fogColorB} onBoundsChange={(side, value) => setBoundsValue('fogColorB', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, color: [current.fog.color[0], current.fog.color[1], clamp(value, 0, 1)] } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-start" label="Start Distance" value={panelSettings.fog.startDistance} bounds={sliderBounds.fogStartDistance} onBoundsChange={(side, value) => setBoundsValue('fogStartDistance', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, startDistance: Math.min(value, current.fog.endDistance - 0.1) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-end" label="End Distance" value={panelSettings.fog.endDistance} bounds={sliderBounds.fogEndDistance} onBoundsChange={(side, value) => setBoundsValue('fogEndDistance', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, endDistance: Math.max(value, current.fog.startDistance + 0.1) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-density" label="Density" value={panelSettings.fog.density} bounds={sliderBounds.fogDensity} onBoundsChange={(side, value) => setBoundsValue('fogDensity', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, density: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="fog-height-falloff" label="Height Falloff" value={panelSettings.fog.heightFalloff} bounds={sliderBounds.fogHeightFalloff} onBoundsChange={(side, value) => setBoundsValue('fogHeightFalloff', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, fog: { ...current.fog, heightFalloff: Math.max(0, value) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Frustum Culling" onExport={() => { void exportDisclosure('Frustum Culling'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.visibility.frustumCullingEnabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, visibility: { ...current.visibility, frustumCullingEnabled: event.target.checked } }))} title="Enable or disable frustum culling." />
            <span title="Enable or disable frustum culling.">Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.visibility.frustumCullingEnabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="frustum-padding" label="Padding" value={panelSettings.visibility.frustumCullingPadding} bounds={sliderBounds.frustumPadding} onBoundsChange={(side, value) => setBoundsValue('frustumPadding', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, visibility: { ...current.visibility, frustumCullingPadding: Math.max(1, value) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Global Illumination" onExport={() => { void exportDisclosure('Global Illumination'); }} />
        <div className="disclosure-content">
          <ExportableSliderControl onExportSlider={exportSliderById} id="lighting-fill-strength" label="Fill Light Strength" value={panelSettings.globalIllumination.fillLightStrength} bounds={sliderBounds.lightingFillStrength} onBoundsChange={(side, value) => setBoundsValue('lightingFillStrength', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, fillLightStrength: Math.max(0, value) } }))} />
          <ExportableSliderControl onExportSlider={exportSliderById} id="lighting-ambient-strength" label="Ambient Strength" value={panelSettings.globalIllumination.ambientStrength} bounds={sliderBounds.lightingAmbientStrength} onBoundsChange={(side, value) => setBoundsValue('lightingAmbientStrength', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, ambientStrength: Math.max(0, value) } }))} />
          <ExportableSliderControl onExportSlider={exportSliderById} id="lighting-env-spec-strength" label="Env Specular Strength" value={panelSettings.globalIllumination.environmentSpecularStrength} bounds={sliderBounds.lightingEnvironmentSpecularStrength} onBoundsChange={(side, value) => setBoundsValue('lightingEnvironmentSpecularStrength', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, environmentSpecularStrength: Math.max(0, value) } }))} />
          <ExportableSliderControl onExportSlider={exportSliderById} id="lighting-shadow-min" label="Shadow Min Visibility" value={panelSettings.globalIllumination.shadowMinVisibility} bounds={sliderBounds.lightingShadowMinVisibility} onBoundsChange={(side, value) => setBoundsValue('lightingShadowMinVisibility', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, shadowMinVisibility: clamp(value, 0, 1) } }))} />
          <details className="hud-sub-disclosure">
            <DisclosureSummary label="Key Light" onExport={() => { void exportDisclosure('Key Light'); }} />
            <div className="sub-disclosure-content">
              <label className="checkbox-row">
                <input
                  name="hud-toggle" type="checkbox"
                  checked={panelSettings.globalIllumination.keyLightEnabled}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    globalIllumination: {
                      ...current.globalIllumination,
                      keyLightEnabled: event.target.checked,
                    },
                  }))}
                />
                <span>Enabled</span>
              </label>
              <fieldset className="capability-fieldset" disabled={!panelSettings.globalIllumination.keyLightEnabled}>
                <label className="checkbox-row">
                  <input
                    name="hud-toggle" type="checkbox"
                    checked={panelSettings.globalIllumination.keyLightSourceVisible}
                    onChange={(event) => updatePanelSettings((current) => ({
                      ...current,
                      globalIllumination: {
                        ...current.globalIllumination,
                        keyLightSourceVisible: event.target.checked,
                      },
                    }))}
                  />
                  <span>Source visible</span>
                </label>
                <label className="checkbox-row">
                  <input
                    name="hud-toggle" type="checkbox"
                    checked={panelSettings.globalIllumination.keyLightSourceEmissive}
                    onChange={(event) => updatePanelSettings((current) => ({
                      ...current,
                      globalIllumination: {
                        ...current.globalIllumination,
                        keyLightSourceEmissive: event.target.checked,
                      },
                    }))}
                  />
                  <span>Render Source as Emissive</span>
                </label>
                <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-source-radius" label="Source Radius" value={panelSettings.globalIllumination.keyLightSourceRadius} bounds={sliderBounds.keyLightSourceRadius} onBoundsChange={(side, value) => setBoundsValue('keyLightSourceRadius', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightSourceRadius: clamp(value, 0.01, 1) } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-edge-softness" label="Edge Softness" value={panelSettings.globalIllumination.keyLightSourceEdgeSoftness} bounds={sliderBounds.keyLightSourceEdgeSoftness} onBoundsChange={(side, value) => setBoundsValue('keyLightSourceEdgeSoftness', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightSourceEdgeSoftness: clamp(value, 0, 1) } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-azimuth" label="Azimuth" value={panelSettings.globalIllumination.keyLightAzimuthDeg} bounds={sliderBounds.keyLightAzimuthDeg} onBoundsChange={(side, value) => setBoundsValue('keyLightAzimuthDeg', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightAzimuthDeg: clamp(value, -180, 180) } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-elevation" label="Elevation" value={panelSettings.globalIllumination.keyLightElevationDeg} bounds={sliderBounds.keyLightElevationDeg} onBoundsChange={(side, value) => setBoundsValue('keyLightElevationDeg', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightElevationDeg: clamp(value, -89, 89) } }))} />
                <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-intensity" label="Intensity" value={panelSettings.globalIllumination.keyLightIntensity} bounds={sliderBounds.keyLightIntensity} onBoundsChange={(side, value) => setBoundsValue('keyLightIntensity', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightIntensity: Math.max(0, value) } }))} />
                <details className="hud-sub-disclosure">
                  <DisclosureSummary label="Color" onExport={() => { void exportDisclosure('Color'); }} />
                  <div className="sub-disclosure-content">
                    <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-color-r" label="R" value={panelSettings.globalIllumination.keyLightColor[0]} bounds={sliderBounds.keyLightColorR} onBoundsChange={(side, value) => setBoundsValue('keyLightColorR', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightColor: [clamp(value, 0, 1), current.globalIllumination.keyLightColor[1], current.globalIllumination.keyLightColor[2]] } }))} />
                    <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-color-g" label="G" value={panelSettings.globalIllumination.keyLightColor[1]} bounds={sliderBounds.keyLightColorG} onBoundsChange={(side, value) => setBoundsValue('keyLightColorG', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightColor: [current.globalIllumination.keyLightColor[0], clamp(value, 0, 1), current.globalIllumination.keyLightColor[2]] } }))} />
                    <ExportableSliderControl onExportSlider={exportSliderById} id="key-light-color-b" label="B" value={panelSettings.globalIllumination.keyLightColor[2]} bounds={sliderBounds.keyLightColorB} onBoundsChange={(side, value) => setBoundsValue('keyLightColorB', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, globalIllumination: { ...current.globalIllumination, keyLightColor: [current.globalIllumination.keyLightColor[0], current.globalIllumination.keyLightColor[1], clamp(value, 0, 1)] } }))} />
                  </div>
                </details>
              </fieldset>
            </div>
          </details>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Grading" onExport={() => { void exportDisclosure('Grading'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.colorGrading.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, colorGrading: { ...current.colorGrading, enabled: event.target.checked } }))} />
            <span>Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.colorGrading.enabled}>
            <ExportableSelectControl
              onExportSelect={exportSliderById}
              id="grading-tonemapper"
              label="Tonemapper"
              value={panelSettings.colorGrading.tonemapper}
              options={TONEMAPPERS.map((tonemapper) => ({ value: tonemapper, label: tonemapper }))}
              onValueChange={(value) => {
                if (!TONEMAPPERS.includes(value as Tonemapper)) {
                  return;
                }
                updatePanelSettings((current) => ({
                  ...current,
                  colorGrading: {
                    ...current.colorGrading,
                    tonemapper: value as Tonemapper,
                  },
                }));
              }}
            />
            <ExportableSliderControl onExportSlider={exportSliderById} id="grading-exposure" label="Exposure" value={panelSettings.colorGrading.exposure} bounds={sliderBounds.gradingExposure} onBoundsChange={(side, value) => setBoundsValue('gradingExposure', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, colorGrading: { ...current.colorGrading, exposure: value } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="grading-contrast" label="Contrast" value={panelSettings.colorGrading.contrast} bounds={sliderBounds.gradingContrast} onBoundsChange={(side, value) => setBoundsValue('gradingContrast', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, colorGrading: { ...current.colorGrading, contrast: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="grading-saturation" label="Saturation" value={panelSettings.colorGrading.saturation} bounds={sliderBounds.gradingSaturation} onBoundsChange={(side, value) => setBoundsValue('gradingSaturation', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, colorGrading: { ...current.colorGrading, saturation: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="grading-temperature" label="Temperature" value={panelSettings.colorGrading.temperature} bounds={sliderBounds.gradingTemperature} onBoundsChange={(side, value) => setBoundsValue('gradingTemperature', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, colorGrading: { ...current.colorGrading, temperature: value } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="grading-tint" label="Tint" value={panelSettings.colorGrading.tint} bounds={sliderBounds.gradingTint} onBoundsChange={(side, value) => setBoundsValue('gradingTint', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, colorGrading: { ...current.colorGrading, tint: value } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Lights" onExport={() => { void exportDisclosure('Lights'); }} />
        <div className="disclosure-content">
          <ExportableSliderControl onExportSlider={exportSliderById} id="lights-max-point" label="Max Point Lights" value={panelSettings.lights.maxPointLights} bounds={sliderBounds.lightsMaxPointLights} onBoundsChange={(side, value) => setBoundsValue('lightsMaxPointLights', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, lights: { ...current.lights, maxPointLights: Math.max(1, Math.round(value)) } }))} />
          <ExportableSliderControl onExportSlider={exportSliderById} id="lights-max-spot" label="Max Spot Lights" value={panelSettings.lights.maxSpotLights} bounds={sliderBounds.lightsMaxSpotLights} onBoundsChange={(side, value) => setBoundsValue('lightsMaxSpotLights', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, lights: { ...current.lights, maxSpotLights: Math.max(0, Math.round(value)) } }))} />
          <ExportableSliderControl onExportSlider={exportSliderById} id="lights-max-directional" label="Max Directional Lights" value={panelSettings.lights.maxDirectionalLights} bounds={sliderBounds.lightsMaxDirectionalLights} onBoundsChange={(side, value) => setBoundsValue('lightsMaxDirectionalLights', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, lights: { ...current.lights, maxDirectionalLights: Math.max(0, Math.round(value)) } }))} />
          <ExportableSliderControl onExportSlider={exportSliderById} id="lights-max-area" label="Max Area Lights" value={panelSettings.lights.maxAreaLights} bounds={sliderBounds.lightsMaxAreaLights} onBoundsChange={(side, value) => setBoundsValue('lightsMaxAreaLights', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, lights: { ...current.lights, maxAreaLights: Math.max(0, Math.round(value)) } }))} />
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Motion Blur" onExport={() => { void exportDisclosure('Motion Blur'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input name="hud-toggle" type="checkbox" checked={panelSettings.motionBlur.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, motionBlur: { ...current.motionBlur, enabled: event.target.checked } }))} />
            <span>Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.motionBlur.enabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="motion-blur-intensity" label="Intensity" value={panelSettings.motionBlur.intensity} bounds={sliderBounds.motionBlurIntensity} onBoundsChange={(side, value) => setBoundsValue('motionBlurIntensity', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, motionBlur: { ...current.motionBlur, intensity: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="motion-blur-shutter" label="Shutter Angle" value={panelSettings.motionBlur.shutterAngle} bounds={sliderBounds.motionBlurShutterAngle} onBoundsChange={(side, value) => setBoundsValue('motionBlurShutterAngle', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, motionBlur: { ...current.motionBlur, shutterAngle: Math.max(0, value) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="motion-blur-samples" label="Sample Count" value={panelSettings.motionBlur.sampleCount} bounds={sliderBounds.motionBlurSampleCount} onBoundsChange={(side, value) => setBoundsValue('motionBlurSampleCount', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, motionBlur: { ...current.motionBlur, sampleCount: Math.max(1, Math.round(value)) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Performance / Quality" onExport={() => { void exportDisclosure('Performance / Quality'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input
              name="hud-toggle"
              type="checkbox"
              checked={panelSettings.performance.vsync}
              onChange={(event) => updatePanelSettings((current) => ({
                ...current,
                performance: { ...current.performance, vsync: event.target.checked },
              }))}
            />
            <span>V-Sync</span>
          </label>
          <ExportableSliderControl
            onExportSlider={exportSliderById}
            id="performance-target-fps"
            label="Target FPS"
            value={panelSettings.performance.targetFps}
            bounds={sliderBounds.performanceTargetFps}
            onBoundsChange={(side, value) => setBoundsValue('performanceTargetFps', side, value)}
            onValueChange={(value) => updatePanelSettings((current) => ({
              ...current,
              performance: {
                ...current.performance,
                targetFps: clampInt(value, 5, 240),
              },
            }))}
          />

          <details className="hud-disclosure hud-sub-disclosure">
            <DisclosureSummary label="Advanced" onExport={() => { void exportDisclosure('LOD'); }} />
            <div className="disclosure-content">
              <label className="checkbox-row">
                <input
                  name="hud-toggle"
                  type="checkbox"
                  checked={panelSettings.performance.lod.enabled}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    performance: {
                      ...current.performance,
                      lod: { ...current.performance.lod, enabled: event.target.checked },
                    },
                  }))}
                />
                <span>Enable advanced settings</span>
              </label>
              <div className="control-group">
                {(() => {
                  const lod = panelSettings.performance.lod;
                  const profile = resolveLodPresetProfile(lod.qualityPreset);
                  const matches =
                    profile.instanceDensity === lod.instanceDensity &&
                    profile.tessellationFactor === lod.tessellationFactor &&
                    profile.shadowDistanceMultiplier === lod.shadowDistanceMultiplier &&
                    profile.maxTextureSize === lod.maxTextureSize &&
                    profile.mipLodBias === lod.mipLodBias &&
                    profile.maxAnisotropy === lod.maxAnisotropy &&
                    profile.preferCompressedTextures === lod.preferCompressedTextures &&
                    profile.renderScale === lod.renderScale;
                  return (
                    <label htmlFor="lod-quality-preset" className={matches ? undefined : 'is-modified'}>
                      {matches ? 'Quality preset' : 'Quality preset*'}
                    </label>
                  );
                })()}
                <select
                  id="lod-quality-preset"
                  value={panelSettings.performance.lod.qualityPreset}
                  onChange={(event) => {
                    const nextPreset = event.target.value as LodQualityPreset;
                    const profile = resolveLodPresetProfile(nextPreset);
                    updatePanelSettings((current) => ({
                      ...current,
                      performance: {
                        ...current.performance,
                        lod: {
                          ...current.performance.lod,
                          ...profile,
                          qualityPreset: nextPreset,
                        },
                      },
                    }));
                  }}
                >
                  <option value="ultra">Ultra</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                  <option value="very-low">Very low</option>
                </select>
              </div>
              <ExportableSliderControl
                onExportSlider={exportSliderById}
                id="lod-render-scale"
                label="Render scale"
                value={panelSettings.performance.lod.renderScale}
                bounds={sliderBounds.lodRenderScale}
                onBoundsChange={(side, value) => setBoundsValue('lodRenderScale', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  performance: {
                    ...current.performance,
                    lod: { ...current.performance.lod, renderScale: clamp(value, 0.25, 1) },
                  },
                }))}
              />
              <ExportableSliderControl
                onExportSlider={exportSliderById}
                id="lod-instance-density"
                label="Instance density"
                value={panelSettings.performance.lod.instanceDensity}
                bounds={sliderBounds.lodInstanceDensity}
                onBoundsChange={(side, value) => setBoundsValue('lodInstanceDensity', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  performance: {
                    ...current.performance,
                    lod: { ...current.performance.lod, instanceDensity: clamp(value, 0, 1) },
                  },
                }))}
              />
              <ExportableSliderControl
                onExportSlider={exportSliderById}
                id="lod-tessellation-factor"
                label="Tessellation factor"
                value={panelSettings.performance.lod.tessellationFactor}
                bounds={sliderBounds.lodTessellationFactor}
                onBoundsChange={(side, value) => setBoundsValue('lodTessellationFactor', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  performance: {
                    ...current.performance,
                    lod: { ...current.performance.lod, tessellationFactor: clamp(value, 0.25, 1) },
                  },
                }))}
              />
              <ExportableSliderControl
                onExportSlider={exportSliderById}
                id="lod-shadow-distance-multiplier"
                label="Shadow distance multiplier"
                value={panelSettings.performance.lod.shadowDistanceMultiplier}
                bounds={sliderBounds.lodShadowDistanceMultiplier}
                onBoundsChange={(side, value) => setBoundsValue('lodShadowDistanceMultiplier', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  performance: {
                    ...current.performance,
                    lod: { ...current.performance.lod, shadowDistanceMultiplier: clamp(value, 0.25, 2) },
                  },
                }))}
              />
              <div className="control-group">
                <label htmlFor="lod-max-texture-size">Max texture size</label>
                <select
                  id="lod-max-texture-size"
                  value={String(panelSettings.performance.lod.maxTextureSize)}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    performance: {
                      ...current.performance,
                      lod: {
                        ...current.performance.lod,
                        maxTextureSize: Number(event.target.value) as LodMaxTextureSize,
                      },
                    },
                  }))}
                >
                  <option value="256">256</option>
                  <option value="512">512</option>
                  <option value="1024">1024</option>
                  <option value="2048">2048</option>
                  <option value="4096">4096</option>
                  <option value="8192">8192</option>
                  <option value="0">Unlimited</option>
                </select>
              </div>
              <ExportableSliderControl
                onExportSlider={exportSliderById}
                id="lod-mip-lod-bias"
                label="Mip LOD bias"
                value={panelSettings.performance.lod.mipLodBias}
                bounds={sliderBounds.lodMipLodBias}
                onBoundsChange={(side, value) => setBoundsValue('lodMipLodBias', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  performance: {
                    ...current.performance,
                    lod: { ...current.performance.lod, mipLodBias: clamp(value, -2, 4) },
                  },
                }))}
              />
              <div className="control-group">
                <label htmlFor="lod-max-anisotropy">Max anisotropy</label>
                <select
                  id="lod-max-anisotropy"
                  value={String(panelSettings.performance.lod.maxAnisotropy)}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    performance: {
                      ...current.performance,
                      lod: {
                        ...current.performance.lod,
                        maxAnisotropy: Number(event.target.value) as LodMaxAnisotropy,
                      },
                    },
                  }))}
                >
                  <option value="1">1</option>
                  <option value="2">2</option>
                  <option value="4">4</option>
                  <option value="8">8</option>
                  <option value="16">16</option>
                </select>
              </div>

              <details className="hud-disclosure hud-sub-disclosure">
                <DisclosureSummary label="Texture Compression" onExport={() => { void exportDisclosure('Texture Compression'); }} />
                <div className="disclosure-content">
                  <label className="checkbox-row">
                    <input
                      name="hud-toggle"
                      type="checkbox"
                      checked={panelSettings.performance.lod.preferCompressedTextures}
                      onChange={(event) => updatePanelSettings((current) => ({
                        ...current,
                        performance: {
                          ...current.performance,
                          lod: { ...current.performance.lod, preferCompressedTextures: event.target.checked },
                        },
                      }))}
                    />
                    <span>Prefer compressed textures</span>
                  </label>
                  {(['bc', 'astc', 'etc2'] as const).map((family) => {
                    const allowed = panelSettings.performance.lod.allowedCompressedFormats;
                    const checked = allowed.includes(family);
                    return (
                      <label key={family} className="checkbox-row">
                        <input
                          name="hud-toggle"
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => updatePanelSettings((current) => {
                            const set = new Set<CompressedTextureFamily>(current.performance.lod.allowedCompressedFormats);
                            if (event.target.checked) {
                              set.add(family);
                            } else {
                              set.delete(family);
                            }
                            return {
                              ...current,
                              performance: {
                                ...current.performance,
                                lod: {
                                  ...current.performance.lod,
                                  allowedCompressedFormats: Array.from(set),
                                },
                              },
                            };
                          })}
                        />
                        <span>{family.toUpperCase()}</span>
                      </label>
                    );
                  })}
                </div>
              </details>
            </div>
          </details>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Reflections" onExport={() => { void exportDisclosure('Reflections'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input
              name="hud-toggle" type="checkbox"
              checked={effectiveReflectionMode !== 'none'}
              onChange={(event) => updatePanelSettings((current) => ({
                ...current,
                reflections: {
                  ...current.reflections,
                  mode: event.target.checked ? 'probe' : 'none',
                },
              }))}
            />
            <span>Enabled</span>
          </label>

          <fieldset className="capability-fieldset" disabled={probeControlsDisabled}>
            <label className="checkbox-row">
              <input name="hud-toggle" type="checkbox" checked={panelSettings.reflections.planar.enabled} onChange={(event) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, planar: { ...current.reflections.planar, enabled: event.target.checked } } }))} />
              <span>Planar Reflections Enabled</span>
            </label>
            <ExportableSliderControl onExportSlider={exportSliderById} id="reflections-probe-max-count" label="Probe Max Count" value={panelSettings.reflections.probe.maxProbeCount} bounds={sliderBounds.reflectionProbeMaxCount} onBoundsChange={(side, value) => setBoundsValue('reflectionProbeMaxCount', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, probe: { ...current.reflections.probe, maxProbeCount: Math.max(0, Math.round(value)) } } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="reflections-probe-strength" label="Probe Strength" value={panelSettings.reflections.probe.strength} bounds={sliderBounds.reflectionProbeStrength} onBoundsChange={(side, value) => setBoundsValue('reflectionProbeStrength', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, probe: { ...current.reflections.probe, strength: Math.max(0, value) } } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="reflections-planar-max-count" label="Planar Max Count" value={panelSettings.reflections.planar.maxPlanarCount} bounds={sliderBounds.reflectionPlanarMaxCount} onBoundsChange={(side, value) => setBoundsValue('reflectionPlanarMaxCount', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, planar: { ...current.reflections.planar, maxPlanarCount: Math.max(0, Math.round(value)) } } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="reflections-planar-strength" label="Planar Strength" value={panelSettings.reflections.planar.strength} bounds={sliderBounds.reflectionPlanarStrength} onBoundsChange={(side, value) => setBoundsValue('reflectionPlanarStrength', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, planar: { ...current.reflections.planar, strength: Math.max(0, value) } } }))} />
          </fieldset>

          <fieldset className="capability-fieldset" disabled={reflectionEdgeControlsDisabled}>
            <ExportableSliderControl onExportSlider={exportSliderById} id="reflections-edge-fade-start" label="Edge Fade Start" value={panelSettings.reflections.edgeFadeStart} bounds={sliderBounds.reflectionEdgeFadeStart} onBoundsChange={(side, value) => setBoundsValue('reflectionEdgeFadeStart', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, edgeFadeStart: clamp(value, 0, 0.999), edgeFadeEnd: Math.max(clamp(value, 0, 0.999) + 0.001, current.reflections.edgeFadeEnd) } }))} />
            <ExportableSliderControl onExportSlider={exportSliderById} id="reflections-edge-fade-end" label="Edge Fade End" value={panelSettings.reflections.edgeFadeEnd} bounds={sliderBounds.reflectionEdgeFadeEnd} onBoundsChange={(side, value) => setBoundsValue('reflectionEdgeFadeEnd', side, value)} onValueChange={(value) => updatePanelSettings((current) => ({ ...current, reflections: { ...current.reflections, edgeFadeEnd: clamp(value, current.reflections.edgeFadeStart + 0.001, 1) } }))} />
          </fieldset>
        </div>
      </details>

      <details className="hud-disclosure">
        <DisclosureSummary label="Shadows" onExport={() => { void exportDisclosure('Shadows'); }} />
        <div className="disclosure-content">
          <label className="checkbox-row">
            <input
              name="hud-toggle" type="checkbox"
              checked={panelSettings.shadows.enabled}
              onChange={(event) => updatePanelSettings((current) => ({
                ...current,
                shadows: {
                  ...current.shadows,
                  enabled: event.target.checked,
                },
              }))}
            />
            <span>Enabled</span>
          </label>
          <fieldset className="capability-fieldset" disabled={!panelSettings.shadows.enabled}>
            <details className="hud-sub-disclosure">
              <DisclosureSummary label="Shared" onExport={() => { void exportDisclosure('Shared'); }} />
              <div className="sub-disclosure-content">
              <ExportableSelectControl
                onExportSelect={exportSliderById}
                id="shadow-filter"
                label="Filter"
                value={panelSettings.shadows.filter}
                options={SHADOW_FILTERS.map((filter) => ({ value: filter, label: filter }))}
                onValueChange={(value) => {
                  if (!SHADOW_FILTERS.includes(value as ShadowFilter)) {
                    return;
                  }
                  updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      filter: value as ShadowFilter,
                    },
                  }));
                }}
              />
              <ExportableSelectControl
                onExportSelect={exportSliderById}
                id="shadow-atlas"
                label="Atlas Size"
                value={String(panelSettings.shadows.atlasSize)}
                options={SHADOW_ATLAS_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
                onValueChange={(value) => {
                  const nextAtlasSize = Number(value);
                  if (!SHADOW_ATLAS_SIZES.includes(nextAtlasSize as ShadowConfig['atlasSize'])) {
                    return;
                  }
                  updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      atlasSize: nextAtlasSize as ShadowConfig['atlasSize'],
                    },
                  }));
                }}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="shadow-map-bias"
                label="Shadow Map Bias"
                value={panelSettings.shadows.shadowMapBias}
                bounds={sliderBounds.shadowMapBias}
                onBoundsChange={(side, value) => setBoundsValue('shadowMapBias', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    shadowMapBias: Math.max(0, value),
                  },
                }))}
              />
              </div>
            </details>

            <details className="hud-sub-disclosure">
              <DisclosureSummary label="Directional" onExport={() => { void exportDisclosure('Directional'); }} />
              <div className="sub-disclosure-content">
              <div className="control-group">
                <label htmlFor="shadow-directional-technique">Technique</label>
                <select
                  id="shadow-directional-technique"
                  value={panelSettings.shadows.directionalTechnique}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      directionalTechnique: event.target.value as ShadowTechnique,
                    },
                  }))}
                >
                  {SHADOW_TECHNIQUES.map((technique) => (
                    <option key={technique} value={technique}>
                      {technique}
                    </option>
                  ))}
                </select>
              </div>
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="shadow-cascades"
                label={`Cascade Count: ${panelSettings.shadows.cascadeCount}`}
                value={panelSettings.shadows.cascadeCount}
                bounds={sliderBounds.shadowCascadeCount}
                onBoundsChange={(side, value) => setBoundsValue('shadowCascadeCount', side, value)}
                onValueChange={(value) => {
                  const nextValue = clampInt(value, 1, 4) as ShadowConfig['cascadeCount'];
                  updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      cascadeCount: nextValue,
                    },
                  }));
                }}
              />
              <ExportableSelectControl
                onExportSelect={exportSliderById}
                id="shadow-directional-resolution"
                label="Directional Resolution"
                value={String(panelSettings.shadows.directionalResolution)}
                options={SHADOW_DIRECTIONAL_RESOLUTIONS.map((resolution) => ({ value: String(resolution), label: String(resolution) }))}
                onValueChange={(value) => {
                  const nextResolution = Number(value);
                  if (!SHADOW_DIRECTIONAL_RESOLUTIONS.includes(nextResolution as ShadowConfig['directionalResolution'])) {
                    return;
                  }
                  updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      directionalResolution: nextResolution as ShadowConfig['directionalResolution'],
                    },
                  }));
                }}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="shadow-map-softness"
                label="Directional Softness"
                value={panelSettings.shadows.shadowMapSoftness}
                bounds={sliderBounds.shadowMapSoftness}
                onBoundsChange={(side, value) => setBoundsValue('shadowMapSoftness', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    shadowMapSoftness: Math.max(0, value),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="shadow-map-strength"
                label="Directional Strength"
                value={panelSettings.shadows.shadowMapStrength}
                bounds={sliderBounds.shadowMapStrength}
                onBoundsChange={(side, value) => setBoundsValue('shadowMapStrength', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    shadowMapStrength: clamp(value, 0, 1),
                  },
                }))}
              />
              </div>
            </details>

            <details className="hud-sub-disclosure">
              <DisclosureSummary label="Point" onExport={() => { void exportDisclosure('Point'); }} />
              <div className="sub-disclosure-content">
              <div className="control-group">
                <label htmlFor="shadow-point-technique">Technique</label>
                <select
                  id="shadow-point-technique"
                  value={panelSettings.shadows.pointTechnique}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      pointTechnique: event.target.value as ShadowTechnique,
                    },
                  }))}
                >
                  {SHADOW_TECHNIQUES.map((technique) => (
                    <option key={technique} value={technique}>
                      {technique}
                    </option>
                  ))}
                </select>
              </div>
              <ExportableSelectControl
                onExportSelect={exportSliderById}
                id="shadow-point-resolution"
                label="Resolution"
                value={String(panelSettings.shadows.pointResolution)}
                options={SHADOW_POINT_RESOLUTIONS.map((resolution) => ({ value: String(resolution), label: String(resolution) }))}
                onValueChange={(value) => {
                  const nextResolution = Number(value);
                  if (!SHADOW_POINT_RESOLUTIONS.includes(nextResolution as ShadowConfig['pointResolution'])) {
                    return;
                  }
                  updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      pointResolution: nextResolution as ShadowConfig['pointResolution'],
                    },
                  }));
                }}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="point-shadow-strength"
                label="Strength"
                value={panelSettings.shadows.pointShadowStrength}
                bounds={sliderBounds.pointShadowStrength}
                onBoundsChange={(side, value) => setBoundsValue('pointShadowStrength', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    pointShadowStrength: clamp(value, 0, 2.5),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="point-shadow-softness"
                label="Softness"
                value={panelSettings.shadows.pointShadowSoftness}
                bounds={sliderBounds.pointShadowSoftness}
                onBoundsChange={(side, value) => setBoundsValue('pointShadowSoftness', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    pointShadowSoftness: clamp(value, 0.1, 0.95),
                  },
                }))}
              />
              </div>
            </details>

            <details className="hud-sub-disclosure">
              <DisclosureSummary label="Spot" onExport={() => { void exportDisclosure('Spot'); }} />
              <div className="sub-disclosure-content">
              <div className="control-group">
                <label htmlFor="shadow-spot-technique">Technique</label>
                <select
                  id="shadow-spot-technique"
                  value={panelSettings.shadows.spotTechnique}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      spotTechnique: event.target.value as ShadowTechnique,
                    },
                  }))}
                >
                  {SHADOW_TECHNIQUES.map((technique) => (
                    <option key={technique} value={technique}>
                      {technique}
                    </option>
                  ))}
                </select>
              </div>
              <ExportableSelectControl
                onExportSelect={exportSliderById}
                id="shadow-spot-resolution"
                label="Resolution"
                value={String(panelSettings.shadows.spotResolution)}
                options={SHADOW_SPOT_RESOLUTIONS.map((resolution) => ({ value: String(resolution), label: String(resolution) }))}
                onValueChange={(value) => {
                  const nextResolution = Number(value);
                  if (!SHADOW_SPOT_RESOLUTIONS.includes(nextResolution as ShadowConfig['spotResolution'])) {
                    return;
                  }
                  updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      spotResolution: nextResolution as ShadowConfig['spotResolution'],
                    },
                  }));
                }}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="spot-shadow-strength"
                label="Strength"
                value={panelSettings.shadows.spotShadowStrength}
                bounds={sliderBounds.spotShadowStrength}
                onBoundsChange={(side, value) => setBoundsValue('spotShadowStrength', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    spotShadowStrength: clamp(value, 0, 2.5),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="spot-shadow-softness"
                label="Softness"
                value={panelSettings.shadows.spotShadowSoftness}
                bounds={sliderBounds.spotShadowSoftness}
                onBoundsChange={(side, value) => setBoundsValue('spotShadowSoftness', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    spotShadowSoftness: clamp(value, 0.1, 0.95),
                  },
                }))}
              />
              </div>
            </details>

            <details className="hud-sub-disclosure">
              <DisclosureSummary label="Area" onExport={() => { void exportDisclosure('Area'); }} />
              <div className="sub-disclosure-content">
              <div className="control-group">
                <label htmlFor="shadow-area-technique">Technique</label>
                <select
                  id="shadow-area-technique"
                  value={panelSettings.shadows.areaTechnique}
                  onChange={(event) => updatePanelSettings((current) => ({
                    ...current,
                    shadows: {
                      ...current.shadows,
                      areaTechnique: event.target.value as ShadowTechnique,
                    },
                  }))}
                >
                  {SHADOW_TECHNIQUES.map((technique) => (
                    <option key={technique} value={technique}>
                      {technique}
                    </option>
                  ))}
                </select>
              </div>
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="area-shadow-strength"
                label="Strength"
                value={panelSettings.shadows.areaShadowStrength}
                bounds={sliderBounds.areaShadowStrength}
                onBoundsChange={(side, value) => setBoundsValue('areaShadowStrength', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    areaShadowStrength: clamp(value, 0, 2.5),
                  },
                }))}
              />
              <ExportableSliderControl onExportSlider={exportSliderById}
                id="area-shadow-softness"
                label="Softness"
                value={panelSettings.shadows.areaShadowSoftness}
                bounds={sliderBounds.areaShadowSoftness}
                onBoundsChange={(side, value) => setBoundsValue('areaShadowSoftness', side, value)}
                onValueChange={(value) => updatePanelSettings((current) => ({
                  ...current,
                  shadows: {
                    ...current.shadows,
                    areaShadowSoftness: clamp(value, 0.1, 0.95),
                  },
                }))}
              />
              </div>
            </details>
          </fieldset>
        </div>
      </details>
    </aside>
  );
};
