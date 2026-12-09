# @dotdotdash/stunner-usd

Optional Universal Scene Description (USD/USDC/USDZ) loader for the
[Stunner](https://github.com/dotdotdashdev/stunner) renderer. Translates a
composed USD stage into a `RenderScene` consumable by `@dotdotdash/stunner-core` — same
shape produced by the built-in glTF loader.

This package is a sibling addon to `@dotdotdash/stunner-draco`: it never imports
`@dotdotdash/stunner-core`'s renderer internals or any 3D library, and `@dotdotdash/stunner-core`
itself does not depend on it. Add it only when you need USD assets.

## Install

```bash
npm install @dotdotdash/stunner-usd fflate
```

`fflate` is a peer dependency (used to unzip USDZ archives and to gunzip
compressed USDC layers).

## Basic Usage

```ts
import { loadUsdSceneFromUrl } from '@dotdotdash/stunner-usd';

const { scene, cameras, warnings } = await loadUsdSceneFromUrl(
  '/models/usd/Train.usdz',
);

for (const w of warnings) console.warn('[usd]', w);
// To use an authored view, pass cameras[0]?.camera when constructing RendererEngine.
engine.setScene(scene);
```

For raw bytes:

```ts
import { loadUsdSceneFromArrayBuffer } from '@dotdotdash/stunner-usd';

const result = await loadUsdSceneFromArrayBuffer(
  bytes,
  'memory://scene.usdz',
);
```

## Options

`LoadUsdSceneOptions` extends `StageOpenOptions` and `BuildSceneOptions`:

| Option            | Type                              | Notes                                                            |
| ----------------- | --------------------------------- | ---------------------------------------------------------------- |
| `resolver`        | `AssetResolver`                   | Custom asset resolver. Defaults to one backed by `globalThis.fetch`. |
| `fetcher`         | `(uri) => Promise<Uint8Array>`    | Used to construct the default resolver in non-browser contexts.  |
| `time`            | `number`                          | USD time code for value resolution. Defaults to `defaultTime`.   |
| `variantSelections` | `Record<string, string>`        | Forced variant choices (`{ "/Asset.shadingVariant": "high" }`).  |
| `purpose`         | `('render'\|'proxy'\|'guide')[]`  | Which `purpose` prims to include. Defaults to `['render']`.      |
| `coordinateSystem` | `'preserve' \| 'rh-y-up'`        | Convert from authored axis to right-handed Y-up if needed.       |

## What Is Returned

```ts
type UsdLoadResult = {
  scene: RenderScene;          // meshes, lights, textureLibrary, environment
  cameras: Array<{ name: string; primPath: string; camera: Camera }>;
  skeletons: SkelData[];       // UsdSkel rest pose + joint topology
  stage: Stage;                // composed stage for further introspection
  warnings: string[];          // soft failures (unsupported prim types, etc.)
};
```

USDZ-internal texture references appear in `scene.textureLibrary` with the
`usd:` prefix and the authored asset path. Resolve them to blob URLs (or your
own URLs) before handing the scene to the renderer — see
[the demo's USD helpers](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/usd/shared.ts) for a concrete pattern.

Use [the `stunner-load-assets` skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-load-assets) for USD loader selection, texture resolution, warnings, and scene cleanup. See [the catalog](https://github.com/dotdotdashdev/stunner#agent-skills) for installation.

## Supported Subset

See [`stunner-core/documentation/usd-package.md`](../stunner-core/documentation/usd-package.md)
for the full schema-by-schema table. Highlights:

- `UsdGeomMesh`, `UsdGeomXform`, `UsdGeomCamera`, `UsdGeomPointInstancer`.
- `UsdLux*` lights including `DomeLight` → `RenderScene.environment` IBL.
- `UsdShadeMaterial` + `UsdPreviewSurface` + `UsdUVTexture` (sampler config
  and `st` transforms respected).
- `UsdSkelSkeleton` + `UsdSkelBlendShape` (rest pose + per-vertex morphs).
- Time-sampled attributes with stepped + linear interpolation.

## Limitations

Subdivision surfaces are rendered as their base mesh; volumes (OpenVDB) and
displacement are unsupported. Morph targets run via WebGPU compute.

Hard exclusions: NURBS patches, USD physics schemas, Hydra render delegates,
MaterialX nodes outside the `UsdPreviewSurface` subset.

## Architecture

```
URL / ArrayBuffer
  → AssetResolver        fetch + USDZ unzip + gunzip
  → loadLayer            USDA / USDC / USDZ auto-detect
  → compose              LayerStack: sublayers, references, payloads, variants
  → ValueResolver        time-sampled attribute resolution
  → schema/* converters  Xform, Mesh, Material, Light, Camera, Skel, …
  → buildRenderScene     → RenderScene, cameras, skeletons, warnings
```

Lower-level helpers (`openStage`, `Stage`, `AssetResolver`) are exported for
consumers that need to inspect the composed stage directly.

## License

Same as the parent Stunner project (private).
