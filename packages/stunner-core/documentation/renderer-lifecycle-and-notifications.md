# Renderer Lifecycle And Notifications

Agent target: understand how the renderer is initialized and how to observe runtime invalidations from app code.

## Source of truth

- `packages/stunner-core/src/renderer/RendererEngine.ts`
- `RendererEngineOptions`
- `RendererEngine.start()`

## Initialization

The renderer is WebGPU-only. The practical entry point is `new RendererEngine(canvas, config, camera, options)` followed by `engine.start()`. `start()` initializes the WebGPU device, creates the post-processing graph, and wires the supplied stage list into the runtime.

`RendererEngineOptions` exposes:

- `onRendererReady?: () => void`
- `onRendererInvalidated?: (event: RendererInvalidationEvent) => void`
- `frameHooks?: RendererFrameHooks`
- `webGpuStages?: WebGpuStage[]`
- `webGpuStageFailurePolicy?: WebGpuStageFailurePolicy`
- `webGpuStageCpuBudgetMs?: number`
- `webGpuWarnOnExternalLayoutMismatch?: boolean`

Behavior:

- `onRendererReady` fires once on the first successful `start()` (and again only if `start()` is invoked after a `dispose()`).
- It is not fired when `start()` is called while already running.
- `start()` throws if WebGPU is unavailable or initialization fails.

## Invalidation events

`onRendererInvalidated` behavior:

- Fired when runtime state invalidates previously created renderer bindings/pipelines.
- Current engine-emitted reasons:
  - `renderer-ready` (`requiresSceneReinit: true`) — first successful initialization.
  - `render-targets-recreated` (`requiresSceneReinit: false`) — canvas resize recreated targets; the emission is throttled to avoid a burst of events.
  - `device-lost` (`requiresSceneReinit: true`) — WebGPU device was lost; all GPU objects are invalid.
- The public invalidation union also includes `pipeline-layout-changed` and `context-lost`, but the current engine implementation does not emit those reasons directly.
- Event payload includes:
  - `reason`, `generation`, `requiresSceneReinit`, optional `detail`.

## App integration pattern

- Surface a clear error if `start()` rejects (WebGPU unavailable).
- Handle `onRendererInvalidated` events:
  - When `requiresSceneReinit` is `true`, any example-owned GPU state (buffers, pipelines, bind groups, textures) is invalid and must be destroyed and recreated. CPU-side scene data (meshes, materials, animations) survives and does not need reloading.
  - Examples that hold GPU state should null their state references on critical invalidation and rely on lazy initialization (e.g., in `beforeFrame`) to rebuild with the new device.
  - Examples that delegate all GPU allocation to the renderer engine (e.g., `pointLights`, `sponza`, `draco`, `modelsAndMaterials`) do not need explicit reinit handling.
  - Resize-driven invalidation is intentionally throttled; a single resize burst should not cause a cascade of reinit work.

## Notes

- WebGPU is required.
- Reflections use probe/planar paths through the WebGPU post graph.
- For glass-like surfaces, use transparent alpha + Fresnel refraction material tuning.
- New GPU-advanced features should be implemented directly against the WebGPU pipeline.
