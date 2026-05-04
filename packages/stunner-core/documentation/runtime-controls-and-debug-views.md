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

Debug views:

- `off`
- `bloom` — bloom contribution (`bloomTex`, ACES tonemapped).
- `clusters` — synthetic cluster-tile overlay.
- `deferred-lighting` — lit scene color before composite/tonemap (`motionTex` / `dofTex`).
- `emissive` — raw emissive material output (`emissiveTex`, ACES tonemapped).
- `emissive-trails` — accumulated emissive history (`emissiveEffectsTex`, ACES tonemapped).
- `gbuffer-depth` — linearized depth proxy (`matTex.y`).
- `gbuffer-normals` — world-space normals from the normal MRT (`normTex.xyz`).
- `light-shafts` — volumetric god-ray contribution (`shaftsTex`, ACES tonemapped).
- `lights` — synthetic light-density heat overlay.
- `metallic` — metallic channel (`matTex.w`).
- `reflection` — reflection probe scene texture (`reflectionSceneTex`, ACES tonemapped).
- `roughness` — roughness channel (`matTex.z`).
- `shadows` — synthetic shadow-strength overlay.
- `ssao` — ambient occlusion factor (`aoTex.r`).

Runtime API helpers:

- `DEBUG_VIEWS`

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

- `RendererHud` uses `DEBUG_VIEWS` directly for the debug selector.
- The `reflections` toggle maps directly to `reflections.mode = 'probe'` (on) or `'none'` (off); no other modes are supported.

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
