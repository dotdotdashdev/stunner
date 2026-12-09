---
name: stunner-load-assets
description: Load, frame, animate, or replace glTF, GLB, Draco-compressed glTF, and USD or USDZ assets in a Stunner scene. Use for loader selection, missing model textures, animation setup, and releasing imported assets.
---

# Load scene assets in Stunner

1. Check the installed Stunner versions and identify the asset's actual format and compression. A `.glb` file can still require Draco. Use the [loader guide](references/loader-guide.md) for entry points, result shapes, and format-specific checks.
2. Start with one known asset. Check the browser's network responses for the model and its dependent textures or buffers. Keep external files reachable relative to the source URL, and check for a routing fallback serving HTML or an unresolved Git LFS pointer in place of asset bytes.
3. Assemble the renderer's `RenderScene` with the imported geometry and its texture library together. Preserve authored transforms and lights unless the app explicitly overrides them. Check scene bounds, units, camera position and clip planes, and add a known light if the asset has none. Use that baseline to assess what the importer produced.
4. Keep the current scene visible until a replacement is ready. Ignore stale loads after a later selection or teardown, and release their results. Dispose the previous glTF or Draco loader result, or revoke app-owned USDZ texture URLs, after the renderer no longer needs them.
5. Verify that the model is visible and textured, a requested animation plays at time-based speed, the replacement path handles missing assets, and switching away releases the previous asset without restarting the canvas.

Read the relevant topic docs under the installed `@dotdotdash/stunner-core` package's `documentation/`, or `packages/stunner-core/documentation/` in a checkout. The loader guide names a specific topic for each format. When using a [current online reference](https://github.com/dotdotdashdev/stunner/tree/main/packages/stunner-core/documentation), confirm the API against the installed version.
