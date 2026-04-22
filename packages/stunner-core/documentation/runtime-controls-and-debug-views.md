# Runtime Controls API

Agent target: build runtime renderer config variants from preset + debug mode + toggles.

## Source of truth

- `packages/stunner-core/src/renderer/debug/RuntimeControls.ts`
- Functions/constants:
  - `QUALITY_PRESETS`
  - `DEBUG_VIEWS`
  - `createDefaultRuntimeToggles()`
  - `buildRuntimeRendererConfig(preset, debugView, toggles, keyLightAzimuthDeg?, keyLightElevationDeg?)`

## Debug view values

WebGPU debug views:

- `off`
- `clusters`
- `lights`
- `shadows`
- `emissive`

WebGL2 debug views:

- `off`
- `gbuffer-albedo`
- `metallic-buffer`
- `roughness-buffer`
- `gbuffer-normals`
- `gbuffer-depth`
- `deferred-lighting`
- `ssao-buffer`
- `emissive-buffer`

Runtime API helpers:

- `WEBGPU_DEBUG_VIEWS`
- `WEBGL2_DEBUG_VIEWS`
- `getDebugViewsForBackend(backend)`

## Runtime feature toggles

`RuntimeFeatureToggles` (returned by `createDefaultRuntimeToggles()` and consumed by `buildRuntimeRendererConfig(...)`):

| Key                | Default | Mapped config effect                                            |
| ------------------ | ------- | --------------------------------------------------------------- |
| `shadows`          | `true`  | Toggles directional/point/spot/area shadow generation.          |
| `ambientOcclusion` | `true`  | `ambientOcclusion.enabled`.                                     |
| `bloom`            | `true`  | `bloom.enabled`.                                                |
| `depthOfField`     | `true`  | `depthOfField.enabled`.                                         |
| `colorGrading`     | `true`  | `colorGrading.enabled`.                                         |
| `motionBlur`       | `true`  | `motionBlur.enabled`.                                           |
| `reflections`      | `true`  | `reflections.mode = 'probe'` when on, `'none'` when off.        |
| `fog`              | `true`  | `fog.enabled`.                                                  |
| `frustumCulling`   | `false` | Toggles per-frame frustum culling on the active scene.          |

Behavior notes:

- `RendererHud` uses `getDebugViewsForBackend(activeBackend)` so the debug selector always matches the active runtime backend.
- WebGL2 debug modes map to deferred-buffer outputs and are presented from live G-buffer attachments/depth.
- The `reflections` toggle never selects `reflections.mode = 'screenSpace'` — that mode is reachable only by writing the renderer config directly (see `renderer-configuration.md`).
- For glass/transmission behavior on WebGL2, use transparent alpha + Fresnel material tuning as fallback.

## Agent guidance

- Use this module to keep runtime toggle behavior consistent with config schema.
- Runtime HUD (`packages/stunner-react/src/hud/RendererHud.tsx`) exposes nested shadow controls by light type:
  - Shared
    - filter, atlas size, directional map bias
  - Directional
    - technique, cascade count, resolution, softness, strength
  - Point
    - technique, resolution, softness, strength
  - Spot
    - technique, resolution, softness, strength
  - Area
    - technique, softness, strength
- Runtime HUD exposes `Lights` as a standalone section (separate from `Clustering`).
- Runtime HUD exposes `Global Illumination` with nested `Key Light` controls.
- Runtime HUD settings import/export supports full payload and partial payload workflows.
- Example HUD (`stunner-demo/src/App.tsx`) exposes pointLights-specific controls including:
  - point light count
  - point light speed
  - point light range
  - point light intensity
  - toggle to enable/disable shadow casting for all dynamic point lights
