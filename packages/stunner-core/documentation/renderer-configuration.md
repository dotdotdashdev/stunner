# Renderer Configuration API

Agent target: configure renderer behavior through typed presets and overrides.

## Source of truth

- `packages/stunner-core/src/renderer/config/RendererConfig.ts`
- Primary function: `createRendererConfig(preset, overrides?)`

## Presets

- `low`
- `medium`
- `high`
- `ultra`
- `custom` (used for user-defined state)

Preset behavior note:

- `createRendererConfig('custom', overrides)` starts from the `high` baseline, then applies overrides.
- `custom` is not part of the automatic failover ladder (`low` -> `medium` -> `high` -> `ultra`).

## Major config groups

- `clustered`
- `lights`
- `shadows`
- `ambientOcclusion`
- `bloom`
- `emissiveEffects`
- `emissiveEffects.lightShafts` (nested under `emissiveEffects`)
- `depthOfField`
- `colorGrading`
- `motionBlur`
- `reflections`
- `antiAliasing`
- `webgl2`
- `fog`
- `environment`
- `globalIllumination`
- `visibility`

Schema notes:

- `lightShafts` is not a top-level `RendererConfig` group. Use `emissiveEffects.lightShafts`.
- Reflection controls are grouped under `reflections` with nested children:
	- `mode` (`'none' | 'probe' | 'screenSpace'`). The `'screenSpace'` value selects the legacy SSR path; runtime defaults and the runtime feature toggle map to `'probe'` or `'none'` only (see `runtime-controls-and-debug-views.md`).
	- `screenSpaceReflections` (`ScreenSpaceReflectionsConfig`) — legacy SSR config retained for backward-compatible settings import. The active reflection paths are `probe` and `planar`; SSR fields are honored only when `mode === 'screenSpace'`.
	- `edgeFadeStart` (normalized border distance in `[0, 1]` where reflection contribution fade begins; `0` = border, `1` = screen center)
	- `edgeFadeEnd` (normalized border distance in `[0, 1]` where full reflection contribution is restored)
	- `probe`
	- `planar`
- `reflections.edgeFadeStart` and `reflections.edgeFadeEnd` reduce edge-seam artifacts in reflection compositing. They are used by WebGPU probe/refraction compositing and WebGL2 probe/planar reflection compositing.
- Global key light controls all live in `globalIllumination`, including `keyLightAzimuthDeg` and `keyLightElevationDeg`.
- `environment` controls the procedural sky and horizon blend (`skyEnabled`, `horizonBlendStart`, `horizonBlendEnd`, `horizonFogInfluence`, `groundLift`, `skyColorAboveHorizon`, `skyColorBelowHorizon`, `horizonFogColor`). See `sky-and-environment.md`.
- `lightingTuning` is deprecated and not supported in current docs/API.

## WebGL2-specific config

`RendererConfig.webgl2` defines fallback-path controls and runtime limits:

- `renderScale`
- `maxTextureUnits`
- `deferredMrtEnabled`
- `maxPointLights`
- `maxSpotLights`
- `maxAreaLights`

## Anti-aliasing config

`RendererConfig.antiAliasing` defines backend-agnostic AA mode and WebGPU MSAA behavior:

- `mode` (`'none' | 'fxaa' | 'smaa'`)
- `webgpuMsaaSamples` (`1`) — legacy field. WebGPU scene-pass MSAA is fixed at
  `1x`; non-`1` values are clamped at runtime. The `4x` option was removed
  because the multisampled depth target it required prevented later passes
  (notably the water render pass) from sampling `scene-depth`.

Runtime behavior notes:

- In WebGL2 mode, the engine clamps `lights.maxPointLights`, `lights.maxSpotLights`, and `lights.maxAreaLights` against `webgl2` caps.
- For glass/transmission fallback on WebGL2, use transparent materials with alpha + Fresnel refraction tuning.
- In WebGL2 mode, deferred and post passes run at `webgl2.renderScale` internal resolution and present to full canvas.
- In WebGL2 mode, `antiAliasing.mode` controls final post AA (`none`, `fxaa`, or `smaa`).
- In WebGPU mode, `antiAliasing.mode` controls final post AA. Scene MSAA is fixed at `1x` (`antiAliasing.webgpuMsaaSamples` is preserved for back-compat only).

## Shadow config notes

- `shadows` now supports per-light-type techniques and controls:
	- `directionalTechnique`, `pointTechnique`, `spotTechnique`, `areaTechnique`
	- `shadowMapBias`, `shadowMapSoftness`, `shadowMapStrength` (directional map path)
	- `pointShadowStrength`, `pointShadowSoftness`
	- `spotShadowStrength`, `spotShadowSoftness`
	- `areaShadowStrength`, `areaShadowSoftness`
- Presets default all techniques to `shadow-map`.

## Agent guidance

- Always start from a preset, then apply targeted overrides.
- Keep override payload minimal to reduce accidental config drift.
