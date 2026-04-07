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
- `screenSpaceReflections`
- `fog`
- `environment`
- `globalIllumination`
- `visibility`

Schema notes:

- `lightShafts` is not a top-level `RendererConfig` group. Use `emissiveEffects.lightShafts`.
- Global key light controls live in `globalIllumination`, while key light azimuth/elevation live in `shadows`.
- `lightingTuning` is deprecated and not supported in current docs/API.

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
