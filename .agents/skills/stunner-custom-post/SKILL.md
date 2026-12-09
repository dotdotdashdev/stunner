---
name: stunner-custom-post
description: Inject custom WebGPU post-processing passes into a Stunner app. Use for fullscreen WGSL effects such as cel shading, chromatic aberration, and color transforms, including stage ordering, texture contracts, and GPU resource cleanup.
---

# Inject a custom post pass in Stunner

1. Verify that the scene renders with its existing pipeline. Implement the effect as an app-owned stage and register it through `RendererEngineOptions.webGpuStages` before starting the engine. Preserve other stages and frame hooks. Use the stage's `enabled` callback or an app-owned flag for live toggles without restarting the renderer.
2. Pick the injection point based on which pass should consume the result. Use `pre-post` after the scene prepass when built-in effects such as bloom or depth of field must see the change to `scene-hdr`. Use `pre-composite` for a fullscreen effect after those passes but before color grading, final anti-aliasing, and presentation. `pre-scene` runs before current-frame scene textures have been drawn.
3. Declare resource names and kinds in `reads` and `writes`. Read the current handles from `context.resources`, use the provided `context.encoder`, and keep commands synchronous. Sample the source and render into a separate, format-compatible scratch target. End the render pass before copying the result back to the engine textures the next pass actually samples.
4. Follow the Crowd and City pattern for a late color effect. Composite in Stunner `0.5.0` binds the original `dof` and `motion-blur` views before it calls `pre-composite`. Copy into the original textures to affect both branches. A `resources.set(...)` entry helps later injected stages discover a handle, but it does not rebind composite. For multiple app-owned passes, use unique intermediate IDs and keep the original destination handles available for the final copy.
5. Reuse GPU pipelines per device and output format. Reallocate scratch targets when `context.width` or `context.height` changes, including render scale changes. Reset GPU state on invalidation when `requiresSceneReinit` is true, and explicitly dispose the app-owned resources on teardown. Borrow engine handles for each call rather than caching them across frames or views.
6. Verify the effect on and off, with motion blur enabled and disabled, and after resizing. Check the browser console even if normal rendering continues under `skip-stage`. `stage:<injectionPoint>:<name>` metrics and `webGpuStageCpuBudgetMs` report CPU encoding time. Compare total frame time to measure the actual effect cost, including extra views if the scene uses camera textures.

## References

- [Minimal fullscreen pass](references/pre-composite-example.md) shows a typed, app-owned stage and the final HDR copy.
- [Crowd](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/crowd.ts) uses scene normals and materials for cel shading and edges. [City](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/usd/city.ts) samples HDR color for chromatic aberration. [CanvasStage](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/components/CanvasStage.tsx) connects their stage options to the engine.
- Read `advanced/pass-injection.md` and `webgpu-production-frame-pipeline.md` in the installed core package's `documentation/` directory. Check resource names and bindings in the installed `WebGpuPostGraph.ts` before using patterns from a newer release.
