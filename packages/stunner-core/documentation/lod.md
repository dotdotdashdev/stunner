# Level of Detail (LOD) System

Agent target: tune mobile/low-end performance through a single config
struct without touching scene authoring, materials, or pipeline code.

## Source of truth

- `packages/stunner-core/src/renderer/config/RendererConfig.ts`
  (`PerformanceConfig`, `LodQualityPreset`, `LodMaxTextureSize`,
  `LodMaxAnisotropy`, `CompressedTextureFamily`)
- `packages/stunner-core/src/renderer/mesh/LodSelection.ts`
  (`selectLod`, `computeFadeAlpha`, `LOD_FADE_CULL_EPSILON`)
- `packages/stunner-core/src/renderer/mesh/SceneTypes.ts`
  (`LodChainEntry`, optional `lod`, `fadeStart`, `fadeEnd` on
  `SceneMeshInstance` and `SceneInstancedMesh`)
- `packages/stunner-core/src/renderer/mesh/MeshFactory.ts`
  (`tessellationFactor` on every factory option type;
  `applyTessellationFactor` helper)
- `packages/stunner-core/src/renderer/mesh/MeshDisplacement.ts`
  (`subdivideGeometry(geometry, iterations, tessellationFactor?)`)
- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
  (sampler descriptor builders, texture-upload cap, capability
  detection, `applyLodConfig`, `getSupportedCompressedTextureFamilies`,
  `getActiveCompressedTextureFamily`)
- `packages/stunner-core/src/renderer/RendererEngine.ts`
  (`updateConfig` propagates the LOD-related `performance` fields to
  the post graph; `getSupportedCompressedTextureFamilies` re-exports
  the device list)

## Schema

LOD knobs live directly on `PerformanceConfig` (alongside `vsync`,
`targetFps`, and `renderScale`):

```ts
type PerformanceConfig = {
  vsync: boolean;
  targetFps: number;
  renderScale: number;

  qualityPreset: 'ultra' | 'high' | 'medium' | 'low' | 'very-low';
  instanceDensity: number;            // [0, 1]
  tessellationFactor: number;         // [0.25, 1]
  shadowDistanceMultiplier: number;   // [0.25, 2]
  maxTextureSize: 0 | 256 | 512 | 1024 | 2048 | 4096 | 8192;
  mipLodBias: number;                 // [-2, +4]
  maxAnisotropy: 1 | 2 | 4 | 8 | 16;
  preferCompressedTextures: boolean;
  allowedCompressedFormats: ('bc' | 'etc2' | 'astc')[];
};
```

There is no separate `LodConfig` struct and no master `enabled` flag:
every knob has a natural off-state (`instanceDensity: 1`,
`tessellationFactor: 1`, `shadowDistanceMultiplier: 1`,
`maxTextureSize: 0`, `mipLodBias: 0`, `maxAnisotropy: 1`,
`preferCompressedTextures: false`) which together reproduce the
pre-LOD visual byte-for-byte. The HUD's `Quality preset` dropdown
cascades a row of these values in one click.

## Distance-based selection (types only today)

`SceneMeshInstance.lod?: LodChainEntry[]` and
`SceneInstancedMesh.lod?: LodChainEntry[]` describe a discrete chain of
geometries sorted by ascending switch distance. The runtime contract is
implemented by `selectLod(distance, chain)`:

```text
distance < chain[0].distance        -> pick entry 0 (near bucket)
chain[i].distance <= distance       -> entry i is the new candidate
                                       (loop forward)
distance < chain[i+1].distance      -> stop
```

Distances passed to `selectLod` are world-space camera-to-instance
distances. The post graph today hosts the type slot but does not yet
swap geometries per-instance during the draw pass; treat the field as a
forward-compatible authoring contract that the pipeline will honor in a
follow-up wiring pass.

## Distance fade (types only today)

`fadeStart` / `fadeEnd` on the same types describe a linear opacity
ramp:

```text
distance <= fadeStart -> alpha = 1
fadeStart < distance < fadeEnd -> alpha = 1 - (distance - fadeStart) / (fadeEnd - fadeStart)
distance >= fadeEnd -> alpha = 0 (instance culled)
```

`computeFadeAlpha` returns the alpha; instances whose alpha falls below
`LOD_FADE_CULL_EPSILON` are intended to be skipped before submission.
As with discrete LOD chain selection, the pipeline-side wiring is a
follow-up; the helper is provided so authoring tools and host code can
share the math today.

## Instance density

`instanceDensity` is a host-side multiplier that examples must apply
before invoking the renderer. The current monorepo implements this in
`stunner-demo/src/App.tsx`:

```ts
const density = config.performance.instanceDensity;
const scaled = Math.max(MIN, Math.min(MAX, Math.round(authored * density)));
```

Examples that consume the multiplier today: `pointLights`, `flocking`,
`crowd`, `hills`. New examples that author large instance counts should
follow the same pattern.

## Tessellation factor

`tessellationFactor` is consumed by:

1. Every `MeshFactory.create*` factory through the `tessellationFactor`
   option (defaults to `1`). Each factory multiplies its segment counts
   by the factor and clamps to a per-shape minimum.
2. `subdivideGeometry(geometry, iterations, tessellationFactor)` in
   `MeshDisplacement.ts`. Effective iteration count is
   `floor(iterations * tessellationFactor)`, so a factor of `0.5`
   halves subdivision (which itself quarters the resulting triangle
   count growth).

Authoring code should plumb the factor through their own option types
or read `RendererConfig.performance.tessellationFactor` directly
when constructing geometry.

## Shadow distance multiplier

`shadowDistanceMultiplier` is wired into the directional shadow ortho
box as a **caster-cull radius**. When `< 1`, casters whose distance
from the camera exceeds `camera.far * shadowDistanceMultiplier` are
excluded from the bounds accumulation, so the orthographic box
naturally tightens around the viewer-relevant portion of the scene
and the remaining envelope gains texel density. The orthographic Z
range and the included casters' extents are never artificially
shrunk, so depth comparisons remain correct and excluded casters do
not produce clamp-to-edge smearing on receivers. A multiplier `>= 1`
is a no-op and matches the pre-LOD baseline; values `> 1` are
reserved for future use when the shadow renderer also expands draw
lists.

## Texture cap (`maxTextureSize`)

Every loader that calls `loadTextureFromUrl` or
`loadTextureArrayFromUrls` first decodes via `createImageBitmap`, then
runs a `downsampleImageBitmap(image, cap)` pass. The pass is a no-op
when the longest edge already fits within the cap. Otherwise
`createImageBitmap` is re-invoked with `resizeWidth`, `resizeHeight`,
and `resizeQuality: 'high'`, which every modern browser implements
with an internal high-quality filter (typically Lanczos or bicubic).

The cap is read at every upload, so HUD edits affect newly loaded
assets immediately. Cached textures are not re-uploaded; the demo
host detects a `maxTextureSize` change in `handleRendererConfigChange`
and bumps a `lodReloadKey` folded into the `CanvasStage` key, which
remounts the stage and re-decodes assets against the new cap. Hosts
that do not want this behavior can keep the previous "wait for the
next scene swap" semantics.

## Sampler bias and anisotropy

`materialSampler` and `environmentSampler` are constructed from
`buildMaterialSamplerDescriptor(performance)` and
`buildEnvironmentSamplerDescriptor(performance)`. `mipLodBias` and
`maxAnisotropy` are baked into these samplers at construction time, but
`applyLodConfig` detects changes to either field and recreates both
samplers in place; every cached per-mesh and per-instanced-mesh bind
group that referenced the old material sampler is rebuilt against the
new one in the same call, so the changes are visible on the next
frame without a renderer reload.
Bind groups that the post graph creates lazily each frame (transparent
non-default blend modes, `gpuExternal` pipelines, the composite pass)
pick up the new sampler automatically.

## Texture compression (passive opt-in)

The runtime never compresses textures itself. When
`preferCompressedTextures` is `true` and the device exposes one of the
families in `allowedCompressedFormats` (or any family if the whitelist
is empty), `getActiveCompressedTextureFamily()` returns the family the
loader would pick. Selection priority is `bc -> astc -> etc2`,
prioritising desktop GPUs (BC is universal on PC) before mobile
families. `getSupportedCompressedTextureFamilies()` mirrors the device
feature list for HUD display.

When `preferCompressedTextures` is `false`, every upload uses RGBA8
unconditionally. The framework does not yet ship a KTX2 transcoder;
integration plug-ins are expected to provide the transcode path and
emit RGBA8 fall-backs when no acceptable family resolves.

## HUD integration

The renderer HUD nests an LOD sub-disclosure inside the `Performance`
disclosure with one control per field, plus a `Texture Compression`
sub-sub-disclosure for the compression toggles. Every slider has a
`lod-*` id and is wired through `exportSliderById`,
`applyImportedSettings`, and `exportDisclosure` so the import / export
JSON round-trip preserves the full struct.

## Settings JSON shape

```json
{
  "panelSettings": {
    "performance": {
      "vsync": true,
      "targetFps": 60,
      "renderScale": 0.5,
      "qualityPreset": "low",
      "instanceDensity": 0.25,
      "tessellationFactor": 0.5,
      "shadowDistanceMultiplier": 0.5,
      "maxTextureSize": 1024,
      "mipLodBias": 0.5,
      "maxAnisotropy": 2,
      "preferCompressedTextures": true,
      "allowedCompressedFormats": []
    }
  }
}
```

The mobile JSONs ship with the `low` preset above; the desktop JSONs
ship with the `high` preset (`renderScale: 1`, `instanceDensity: 1`,
`tessellationFactor: 1`, `maxTextureSize: 4096`, `maxAnisotropy: 8`)
so the desktop visual remains byte-identical to the pre-LOD code path
until the user opts into a different preset.

## Per-preset defaults

See the matrix in `quality-matrix.md`.

## Agent guidance

- Treat LOD as a passive system: keep all changes additive. The
  per-preset defaults for `high` and `ultra` use neutral values
  (`instanceDensity: 1`, `tessellationFactor: 1`, etc.) so the
  default visual matches the pre-LOD code path.
- When wiring a new instanced example, read `instanceDensity` and
  clamp; never silently ignore it.
- When authoring procedural geometry, accept `tessellationFactor` as
  an option and forward it to factories.
- Never write a host-side compressed-texture encoder. Compression is
  source-asset territory; the runtime only consumes pre-baked KTX2.
