---
name: stunner-gsplat
description: Load, frame, and render 3D Gaussian splats with Stunner's Gaussian splat addon. Use for SOG, binary Gaussian PLY, zipped PLY, invisible or upside-down scans, and splat stage integration or performance.
---

# Render Gaussian splats in Stunner

1. Use compatible npm versions of `@dotdotdash/stunner-gsplat` and `@dotdotdash/stunner-core`. Prefer compact SOG for delivery. Use a standard binary little-endian Gaussian splat PLY or a ZIP containing it to compare against the original capture. A generic point-cloud PLY without Gaussian attributes is a different format.
2. Create the addon stage with `createGSplatWebGpuStage(assetUrl, { camera })`. Pass the same `Camera` to the renderer, register the stage in `RendererEngineOptions.webGpuStages` when constructing the engine, and start with a dedicated splat view. An empty `RenderScene` with `meshes: []` and `lights: []` is enough for this baseline.
3. Confirm that the stage loads before adjusting artistic settings. The URL stage loads on the first frames. Check network responses and console warnings for fetch or decode failures. In `0.5.0`, automatic dispatch checks the URL string's trailing extension. If a query string, redirect, or object URL obscures `.ply` or `.zip`, call `loadPlyFromUrl` with the active GPU device and supply the result to the stage. Use `loadSogFromUrl` for explicit SOG loading.
4. Frame the capture with the camera and correct its orientation at the call site using `modelRotation` or `stage.setModelRotation(...)`. Both take `(x, y, z, w)` quaternions. Keep rotation corrections specific to the asset. For animation, integrate using the renderer's frame delta in seconds.
5. Keep the stage at its built-in `pre-post` injection point so it contributes to the live post stack. The addon renders SH0 color only and current splats do not participate in depth occlusion with opaque meshes. Its output is copied to `scene-hdr`; validate any mixed-scene composition against the actual addon before promising it.
6. Call `stage.dispose()` when replacing or removing the stage, and dispose the renderer when the host is removed. Recreate any device-bound data after a renderer invalidation that requires scene reinitialization. Verify the asset appears upright, remains stable while orbiting and resizing, and record frame timing on the target device if performance matters.

Read `gsplat-package.md` in the installed core package's `documentation/` directory or the [library reference](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/documentation/gsplat-package.md). For concrete stage ownership and camera setup, see [the demo's splat integration](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/gsplat.ts). Check the installed version before assuming online examples support the same formats or compositing.
