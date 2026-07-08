# `@dotdotdash/stunner-usd` — USD/USDZ Loader

Optional addon package that loads Pixar Universal Scene Description assets
(`.usda`, `.usdc`, `.usdz`) into Stunner's `RenderScene` shape. Sits alongside
`@dotdotdash/stunner-draco` as a peer addon: opt-in, never imported by `@dotdotdash/stunner-core`,
and free of three.js or any other 3D dependency.

- Source: `stunner/packages/stunner-usd/src/`
- Public entry: `src/index.ts`
- Demo examples (per-asset): `stunner-demo/src/examples/usd/porsche.ts`, `usd/train.ts`, `usd/city.ts`; shared helpers in `usd/shared.ts`
- Demo assets: `stunner-demo/public/models/porsche/`, `train/`, `city/`, `world-of-metal/world_of_metal.usdz`, etc.

## Package Boundaries

- Depends only on `@dotdotdash/stunner-core` (types) and `fflate` (peer, used by USDZ
  unpacking and gzip-compressed `.usdc`).
- Does not import from `@dotdotdash/stunner-react`, `@dotdotdash/stunner-draco`, or any 3D engine.
- Emits `RenderScene`, `Camera`, and a typed `SkelData[]` — same shapes the
  glTF loader produces — so consumers never need USD-specific types.
- All non-fatal issues encountered during composition or scene translation are
  collected on `UsdLoadResult.warnings: string[]` for the demo HUD to surface.

## Public API

```ts
import {
  loadUsdSceneFromUrl,
  loadUsdSceneFromArrayBuffer,
  openStage,
  Stage,
  AssetResolver,
  type UsdLoadResult,
  type LoadUsdSceneOptions,
} from '@dotdotdash/stunner-usd';

const result = await loadUsdSceneFromUrl('/models/foo/foo.usdz');
// result.scene       — RenderScene (meshes, lights, textureLibrary, env, …)
// result.cameras     — Array<{ name, primPath, camera }>
// result.skeletons   — SkelData[] (UsdSkel rest pose + topology)
// result.stage       — composed Stage for further introspection
// result.warnings    — string[] of soft failures
```

`loadUsdSceneFromArrayBuffer(bytes, uri, options?)` is the in-memory variant;
the `uri` argument controls relative-asset resolution.

For lower-level access:

- `openStage(url, options)` → `Stage` (composition only, no schema bridges).
- `Stage.getPrim(path)`, `.resolveAttribute(path, time)` for value resolution.
- `AssetResolver` — pluggable `fetcher` for non-`fetch` environments (Node
  smoke scripts use a filesystem fetcher; see
  `stunner-usd/scripts/smoke*.ts`).

## Pipeline

```
URL/ArrayBuffer
  → AssetResolver           (fetch + USDZ unzip via fflate)
  → loadLayer               (auto-detect USDA / USDC / USDZ)
  → compose (LayerStack)    (sublayers + references + payloads + variants)
  → resolve (ValueResolver) (time-sampled attribute lookup)
  → schema/* converters     (Xformable, Mesh, Material, Light, Camera, Skel,
                             PointInstancer, ShadeGraph)
  → BuildScene              → RenderScene + cameras + skeletons + warnings
```

Internal-texture references inside a `.usdz` archive show up in
`scene.textureLibrary` with the prefix `usd:` (e.g. `usd:0/Textures/foo.png`).
The demo examples resolve these to blob URLs before applying the scene; see
`materialiseUsdTextures` in `stunner-demo/src/examples/usd/shared.ts`.

## Supported Subset

| Schema family            | Status   | Notes                                                    |
| ------------------------ | -------- | -------------------------------------------------------- |
| `UsdGeomXform` / xformOps| Full     | Translate / rotate / scale / matrix / orient (xyzw).     |
| `UsdGeomMesh` (polygons) | Full     | Triangulates n-gons; primvars: `st`, `displayColor`,     |
|                          |          | normals (faceVarying or vertex), tangents.               |
| `UsdGeomSubset`          | Partial  | Material binding per face subset honored; no subdivision |
|                          |          | refinement (rendered as base mesh).                      |
| `UsdGeomPointInstancer`  | Full     | Expanded to per-instance meshes (CPU-side).              |
| `UsdGeomBasisCurves`     | Partial  | Linear curves tessellated as ribbons; cubic approximated.|
| `UsdGeomCamera`          | Full     | Perspective + orthographic; aperture metadata preserved. |
| `UsdLuxDistantLight`     | Full     | → `directional`.                                         |
| `UsdLuxSphereLight`      | Full     | → `point` (radius preserved).                          |
| `UsdLuxRectLight`        | Full     | → `area`, `shape: 'rect'`.                               |
| `UsdLuxDiskLight`        | Full     | → `area`, `shape: 'disk'`.                               |
| `UsdLuxCylinderLight`    | Full     | → `area`, `shape: 'cylinder'`.                           |
| `UsdLuxDomeLight`        | Full     | → `RenderScene.environment` IBL.                         |
| `UsdShadeMaterial`       | Full     | Resolved via `material:binding` + variants.              |
| `UsdPreviewSurface`      | Full     | PBR base/metallic/roughness/normal/emissive/AO/opacity.  |
| `UsdUVTexture`           | Full     | Authored sampler config + `st` transform respected.      |
| `UsdSkelSkeleton`        | Full     | Rest pose + joint hierarchy → `SkelData`.                |
| `UsdSkelBlendShape`      | Full     | Targets uploaded; WebGPU runs morph compute.             |
| Time-sampled attributes  | Partial  | Stepped + linear interpolation; no Hermite tangents.     |

## Limitations

Hard exclusions: NURBS patches, OpenVDB volumes, Hydra render
delegates, USD physics schemas, MaterialX nodes outside the
`UsdPreviewSurface` graph. Subdivision surfaces are evaluated as their base
mesh and displacement is unsupported.

## Demo Pointers

The USD demo is split into three sibling examples in `stunner-demo/src/examples/usd/`:

- `porsche.ts` — single Porsche USDZ on a textured concrete disc; the floor is a subdivided `createCircle` displaced via `applyImageDisplacement` (see `mesh-subdivision-and-displacement.md`); the backdrop is a textured `createSkySphere` (see `sky-and-environment.md`); a single reflection probe encloses the car + floor.
- `train.ts` — locomotive USDZ with a textured sky-sphere backdrop and per-scene reflection probe wiring.
- `city.ts` — three procedural-city variants with sky-sphere backdrop and authored reflection probes preserved from the source scene.

Shared helpers (USD-texture materialisation, scene cloning, reflection-probe utilities) live in `stunner-demo/src/examples/usd/shared.ts`.

Switch examples from the example dropdown HUD. Settings auto-load from per-example, per-platform files: `stunner-demo/public/settings/porsche.desktop.json` (or `porsche.mobile.json` on actual mobile platforms), and likewise for `train.*.json` and `city.*.json`. Mobile variants reduce `targetFps` to 30, disable depth of field and motion blur, and shrink shadow atlas / directional resolution to 2048.

Assets without authored `UsdLux` lights fall back to the renderer's default
directional key so they remain visible. Production consumers should author
lights in their USD source or inject them on the returned `RenderScene`
before calling `engine.setScene(...)`.

## See Also

- `packages/stunner-core/documentation/mesh-and-light-factories.md`
- `packages/stunner-core/documentation/light-buffers.md`
- `packages/stunner-core/documentation/camera-and-controllers.md`
- `packages/stunner-core/documentation/gltf-animation-and-rigging.md`
- `packages/stunner-core/documentation/quality-matrix.md`
- `packages/stunner-core/documentation/draco-addon.md` (sibling addon pattern)
