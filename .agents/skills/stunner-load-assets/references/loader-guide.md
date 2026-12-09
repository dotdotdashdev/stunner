# Choose a Stunner loader

| Asset | Entry point | Result and cautions |
| --- | --- | --- |
| Static glTF or GLB | `loadGltfSceneFromUrl` from `@dotdotdash/stunner-core/renderer/mesh/GltfLoader` | `meshes`, `textureLibrary`, `dispose()`. The URL loader can resolve external buffers and images. Core rejects `KHR_draco_mesh_compression`. |
| Animated glTF or GLB | `loadAnimatedGltfSceneFromUrl` from `@dotdotdash/stunner-core/renderer/mesh/AnimatedGltfLoader` | Adds `controller` to the glTF result. Select a clip using `getClipNames()` and `setClipByName()`, then call `controller.update(deltaTimeMs / 1000)` from the renderer's `beforeFrame` hook. |
| Draco-compressed glTF or GLB | `loadDracoGltfSceneFromUrl` from `@dotdotdash/stunner-draco` | Static result matches core glTF. For animation, use `decodeDracoGltfFromUrlToArrayBuffer` and pass the decoded bytes to core's `loadAnimatedGltfSceneFromArrayBuffer`. The Draco byte-input loader expects GLB. |
| USD, USDA, USDC, or USDZ | `loadUsdSceneFromUrl` from `@dotdotdash/stunner-usd` | Submit `result.scene` and surface `result.warnings`. Use `result.cameras` if the experience should follow a camera authored in the asset. With `loadUsdSceneFromArrayBuffer`, supply the original URI or an equivalent base for relative asset resolution. |

For Draco, check the addon's peer dependencies in the installed manifest. The addon uses `draco3dgltf`, `@gltf-transform/core`, and `@gltf-transform/extensions` for decoding. For USD, `fflate` is a peer. Install only the addons the project needs.

## Texture and animation checks

- **glTF:** Preserve the loader's `textureLibrary` keys when submitting meshes. When combining multiple results, check for overlapping texture IDs and remap both the affected material references and the corresponding texture entries. A scene that swaps geometry without the matching texture table can appear untextured even when every URL is reachable.
- **Animation:** Load a known clip and compare playback under different frame caps. Keep the loader's mesh references that the rig controller updates. Follow the [animated Draco demo](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/brainStemDraco.ts) for decode-then-animate integration.
- **USDZ:** Entries prefixed with `usd:` can refer to textures inside the archive. Resolve them to browser-loadable URLs before submitting the scene. Keep generated object URLs alive while the asset uses them and revoke them on replacement or teardown. Apply the same cleanup to partially prepared or stale loads. See the [USD demo helpers](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/usd/shared.ts) for the resolver and texture materialization path.
- **USD compatibility:** Check warnings before assuming a renderer regression. The current loader supports `UsdPreviewSurface`; arbitrary MaterialX graphs, OpenVDB, physics schemas, and Hydra delegates are outside its scope. Compare against the supported-subset table in `usd-package.md` before choosing an export or conversion path.

## Installed references

- `gltf-animation-and-rigging.md` for clips, skinning, and frame integration.
- `draco-addon.md` for URL versus byte input, decoder dependencies, and cleanup.
- `usd-package.md` for composition, schema coverage, embedded textures, and warnings.
- `camera-and-controllers.md` for framing and camera overrides.
