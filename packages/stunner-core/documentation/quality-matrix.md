# Quality Matrix API

Agent target: use this for preset capability summaries, not for runtime rendering decisions alone.

## Source of truth

- `packages/stunner-core/src/renderer/quality/QualityMatrix.ts`
- Functions:
  - `buildQualityMatrix()`
  - `getQualitySummary(preset)`

## Summary fields

- `preset`
- `maxTotalLights`
- `clusterCountHint`
- `shadowsEnabled`
- `postEffectsEnabled` flags

## Behavior notes

- Presets included: `low`, `medium`, `high`, `ultra`, `custom`.
- `clusterCountHint` is a reference estimate at `1920x1080`.

## LOD defaults per preset

`RendererConfig.performance` carries its own per-preset defaults (LOD knobs are inlined alongside `vsync`, `targetFps`, and `renderScale`)
(see `lod.md`). They are summarized here for parity with the rest of
this matrix:

| Field                       | low      | medium | high  | ultra  |
|-----------------------------|----------|--------|-------|--------|
| `enabled`                   | true     | true   | false | false  |
| `qualityPreset`             | very-low | medium | high  | ultra  |
| `instanceDensity`           | 0.25     | 0.5    | 1.0   | 1.0    |
| `tessellationFactor`        | 0.5      | 0.75   | 1.0   | 1.0    |
| `shadowDistanceMultiplier`  | 0.5      | 0.75   | 1.0   | 1.5    |
| `maxTextureSize`            | 1024     | 2048   | 4096  | 0      |
| `mipLodBias`                | +0.5     | 0      | 0     | -0.25  |
| `maxAnisotropy`             | 2        | 4      | 8     | 16     |
| `preferCompressedTextures`  | true     | true   | true  | true   |
| `allowedCompressedFormats`  | []       | []     | []    | []     |

The `low` and `medium` rows ship with `enabled: true` so deploying a
preset alone yields a usable mobile profile; `high` and `ultra` ship
`enabled: false` so the desktop experience is byte-identical to the
pre-LOD codebase. Authored settings JSONs typically override the desktop
rows to leave LOD off explicitly and the mobile rows to dial knobs to
aggressive fixed values.
