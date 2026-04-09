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
- `webgl2`
- `fog`
- `environment`
- `globalIllumination`
- `visibility`

Schema notes:

- `lightShafts` is not a top-level `RendererConfig` group. Use `emissiveEffects.lightShafts`.
- Reflection controls are grouped under `reflections` with nested children:
	- `mode` (`'none' | 'probe' | 'screenSpace'`)
	- `edgeFadeStart` (normalized border distance in `[0, 1]` where reflection contribution fade begins; `0` = border, `1` = screen center)
	- `edgeFadeEnd` (normalized border distance in `[0, 1]` where full reflection contribution is restored)
	- `screenSpaceReflections`
	- `probe`
	- `planar`
- `reflections.edgeFadeStart` and `reflections.edgeFadeEnd` are primarily used by the WebGPU composite reflection path to reduce edge-seam artifacts from screen-space probe/refraction sampling.
- Global key light controls all live in `globalIllumination`, including `keyLightAzimuthDeg` and `keyLightElevationDeg`.
- `lightingTuning` is deprecated and not supported in current docs/API.

## WebGL2-specific config

`RendererConfig.webgl2` defines fallback-path controls and runtime limits:

- `renderScale`
- `antiAliasing` (`'none' | 'fxaa' | 'smaa'`)
- `maxTextureUnits`
- `deferredMrtEnabled`
- `maxPointLights`
- `maxSpotLights`
- `maxAreaLights`

Runtime behavior notes:

- In WebGL2 mode, the engine clamps `lights.maxPointLights`, `lights.maxSpotLights`, and `lights.maxAreaLights` against `webgl2` caps.
- In WebGL2 mode, `reflections.mode = 'screenSpace'` is coerced to probe fallback behavior in the HUD/runtime path.
- In WebGL2 mode, `reflections.screenSpaceReflections` controls do not activate an SSR pass.
- For glass/transmission fallback on WebGL2, use transparent materials with alpha + Fresnel refraction tuning.
- In WebGL2 mode, deferred and post passes run at `webgl2.renderScale` internal resolution and present to full canvas.
- In WebGL2 mode, `webgl2.antiAliasing` controls final post AA (`none`, `fxaa`, or `smaa`).
- In WebGPU mode, these WebGL2-specific constraints do not apply.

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
