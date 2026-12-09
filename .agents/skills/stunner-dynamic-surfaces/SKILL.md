---
name: stunner-dynamic-surfaces
description: Build in-scene displays using Stunner dynamic textures. Use for live 2D labels and signs, Canvas 2D drawing on meshes, alternate camera feeds, in-world monitors, or picture-in-picture surfaces.
---

# Add dynamic surfaces in Stunner

1. Choose a source for each surface. Use `TextureCanvas` for text, images, or shapes drawn in 2D. Use a `kind: 'renderTarget'` source with its own `Camera` for another view of the scene. Register either source under a unique ID in `scene.dynamicTextures`, then reference that ID from `createDynamicTextureMaterial({ textureId, ... })`. Submit the scene with `engine.setScene(scene)`.
2. Match the material to the display. Use `slots: ['emissive']` for a self-lit screen or label, `['baseColor']` for a lit surface, or both for a lit surface that also glows. Use `transparent: false` for an opaque monitor. Match the mesh proportions to the source aspect ratio and check its front face and UV orientation.
3. For Canvas 2D, register the stable `TextureCanvas.toSource()` object once. Redraw only when the content changes. `draw()` and `clear()` mark the data dirty; `text()` and `roundRect()` on their own need an explicit `markDirty()` after drawing. For a raw canvas or bitmap, advance the registered source's `version` on content changes so the renderer uploads the new pixels.
4. For a camera feed, start with one render target. Set its output dimensions and update its camera pose only as needed. In the current pipeline each enabled target renders another view of the main scene with shared post settings. A smaller output saves target memory, while the render still uses the shared scene buffers. Set `enabled = false` when the feed can retain its last frame. Keep the monitor out of its source camera's framing unless you want feedback from a previous frame.
5. Keep interaction in the app. If a panel needs clicks, use `Camera.rayFromViewport` with canvas-relative coordinates, intersect the panel geometry, and transform its UVs into 2D hit coordinates. On removal, stop app-owned updates, remove the mesh and source ID, and resubmit the scene so the renderer can prune its texture. Release your canvas or bitmap references when they are no longer needed.
6. Verify that a label redraw updates without resubmitting the scene, a disabled monitor stops rendering new views, and removing each display releases it cleanly. Compare frame timing with the monitor enabled and disabled on the intended device.

## References

- [Canvas label and camera monitor](references/display-examples.md) shows the two source types in one scene with a shared cleanup path.
- Read `dynamic-textures.md` and `camera-and-controllers.md` in the installed `@dotdotdash/stunner-core` package's `documentation/` directory. Check version-sensitive behavior against the installed types or the [library guide](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/documentation/dynamic-textures.md).
- The [Spacecraft demo](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/spacecraft.ts) shows a refreshable Canvas 2D texture on in-world geometry.
