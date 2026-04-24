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
- `fog`
- `environment`
- `globalIllumination`
- `visibility`
- `performance`
- `performance` (vsync, targetFps, renderScale, plus the LOD / texture-budget controls inlined: `qualityPreset`, `instanceDensity`, `tessellationFactor`, `shadowDistanceMultiplier`, `maxTextureSize`, `mipLodBias`, `maxAnisotropy`, `preferCompressedTextures`, `allowedCompressedFormats`)

Schema notes:

- `lightShafts` is not a top-level `RendererConfig` group. Use `emissiveEffects.lightShafts`.
- Reflection controls are grouped under `reflections` with nested children:
	- `mode` (`'none' | 'probe'`).
	- `edgeFadeStart` (normalized border distance in `[0, 1]` where reflection contribution fade begins; `0` = border, `1` = screen center)
	- `edgeFadeEnd` (normalized border distance in `[0, 1]` where full reflection contribution is restored)
	- `probe`
	- `planar`
- `reflections.edgeFadeStart` and `reflections.edgeFadeEnd` reduce edge-seam artifacts in reflection compositing through the WebGPU post graph.
- Global key light controls all live in `globalIllumination`, including `keyLightAzimuthDeg` and `keyLightElevationDeg`.
- `environment` controls the procedural sky and horizon blend (`skyEnabled`, `horizonBlendStart`, `horizonBlendEnd`, `horizonFogInfluence`, `groundLift`, `skyColorAboveHorizon`, `skyColorBelowHorizon`, `horizonFogColor`). See `sky-and-environment.md`.
- `lightingTuning` is deprecated and not supported in current docs/API.

## Anti-aliasing config

`RendererConfig.antiAliasing` defines AA mode:

- `mode` (`'none' | 'fxaa' | 'smaa'`)

Runtime behavior notes:

- `antiAliasing.mode` controls final post AA. The scene pass always runs single-sample.

## Performance config

`RendererConfig.performance` controls the renderer's frame scheduler. See `performance-controls.md` for the full discussion; in brief:

- `vsync` (`boolean`, default `true`) — when `true`, frames are scheduled via `requestAnimationFrame` and aligned to the display's vertical sync. When `false`, frames are scheduled via a `MessageChannel` microtask hop (no vsync alignment), useful for benchmarking.
- `targetFps` (`number`, default `240`, range `[5, 240]`, integer step) — upper bound on rendered frames per second. Ticks that fire sooner than `1000 / targetFps` ms after the previous render are skipped; the engine accumulates the elapsed time and passes the larger `deltaTimeMs` into the next rendered frame so animation, camera interpolation, and simulation step in proportion to the rendered cadence.

The defaults (`{ vsync: true, targetFps: 240 }`) are identical across every preset (`low`, `medium`, `high`, `ultra`); a 240 FPS cap is effectively transparent on the common 60/120/144/165 Hz panels.

## LOD config

`RendererConfig.performance` (`PerformanceConfig`) bundles the runtime cadence knobs (`vsync`, `targetFps`, `renderScale`) together with every level-of-detail and texture-budget knob. There is no nested `lod` sub-object; LOD fields live directly on `performance`. See `lod.md` for the full schema, semantics, and per-preset defaults table. In brief:

- `enabled` (`boolean`) — master switch. `false` makes every other field a no-op and the renderer behaves exactly as if LOD were absent.
- `qualityPreset` (`'ultra' | 'high' | 'medium' | 'low' | 'very-low'`) — coarse tier examples can branch on; orthogonal to the top-level `RendererConfig.preset`.
- `instanceDensity` (`[0, 1]`) — multiplier on authored instance counts (grass, crowd, particles, swarm lights). Examples must read this and clamp to their own MIN/MAX.
- `tessellationFactor` (`[0.25, 1]`) — multiplier on procedural mesh segment counts and displacement subdivision iterations.
- `shadowDistanceMultiplier` (`[0.25, 2]`) — scales the directional shadow envelope independently of geometric LOD.
- `maxTextureSize` (`0 | 256 | 512 | 1024 | 2048 | 4096 | 8192`) — hard cap on texture dimension at upload (downsampled via `createImageBitmap` resize). `0` disables the cap.
- `mipLodBias` (`[-2, +4]`) — sampler mip bias. Baked into samplers at construction; renderer reload required to change.
- `maxAnisotropy` (`1 | 2 | 4 | 8 | 16`) — anisotropic filtering on material samplers. Same caveat as `mipLodBias`.
- `preferCompressedTextures` (`boolean`) — whether the loader should prefer KTX2/Basis sibling URLs. Detection-only; the loader never auto-encodes.
- `allowedCompressedFormats` (`('bc' | 'etc2' | 'astc')[]`) — whitelist of compressed families. Empty means "any supported".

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
