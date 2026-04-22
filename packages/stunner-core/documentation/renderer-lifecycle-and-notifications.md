# Renderer Lifecycle And Notifications

Agent target: understand how the renderer is initialized and how to observe runtime invalidations from app code.

## Source of truth

- `packages/stunner-core/src/renderer/RendererEngine.ts`
- `RendererEngineOptions`
- `RendererEngine.start()`

## Initialization

The renderer is WebGPU-only. `RendererEngine.start()` initializes the WebGPU device and post-processing graph. If WebGPU is unavailable, `start()` throws.

`RendererEngineOptions` exposes:

- `onRendererReady?: () => void`
- `onRendererInvalidated?: (event: RendererInvalidationEvent) => void`

Behavior:

- `onRendererReady` fires once on the first successful `start()` (and again only if `start()` is invoked after a `dispose()`).
- Not fired when `start()` is called while already running.

## Invalidation events

`onRendererInvalidated` behavior:

- Fired when runtime state invalidates previously created renderer bindings/pipelines.
- Current reasons:
  - `renderer-ready` (`requiresSceneReinit: true`) — first successful initialization.
  - `pipeline-layout-changed` (`requiresSceneReinit` depends on trigger).
  - `render-targets-recreated` (`requiresSceneReinit: false`) — canvas resize recreated targets (throttled).
  - `device-lost` (`requiresSceneReinit: true`) — WebGPU device was lost; all GPU objects are invalid.
- Event payload includes:
  - `reason`, `generation`, `requiresSceneReinit`, optional `detail`.

## App integration pattern

- Surface a clear error if `start()` rejects (WebGPU unavailable).
- Handle `onRendererInvalidated` events:
  - When `requiresSceneReinit` is `true`, any example-owned GPU state (buffers, pipelines, bind groups, textures) is invalid and must be destroyed and recreated. CPU-side scene data (meshes, materials, animations) survives and does not need reloading.
  - Examples that hold GPU state should null their state references on critical invalidation and rely on lazy initialization (e.g., in `beforeFrame`) to rebuild with the new device.
  - Examples that delegate all GPU allocation to the renderer engine (e.g., `pointLights`, `sponza`, `draco`, `modelsAndMaterials`) do not need explicit reinit handling.

## Notes

- WebGPU is required. There is no WebGL2 fallback path or injection-stage API.
- Reflections use probe/planar paths through the WebGPU post graph.
- For glass-like surfaces, use transparent alpha + Fresnel refraction material tuning.
- New GPU-advanced features should be implemented directly against the WebGPU pipeline.
