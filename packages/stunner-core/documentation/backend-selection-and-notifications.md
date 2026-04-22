# Backend Selection And Notifications

Agent target: understand how the WebGPU backend is initialized and how to observe runtime invalidations from app code.

## Source of truth

- `packages/stunner-core/src/renderer/RendererEngine.ts`
- `RendererEngineOptions`
- `RendererEngine.start()`

## Backend selection inputs

The renderer is WebGPU-only. `RendererEngineOptions` exposes:

- `webGpuOnly?: boolean` — kept for back-compat. WebGPU is always required; if it is unavailable, `start()` throws.

There is no longer a WebGL2 fallback. `RenderBackend` is the literal `'webgpu'`.

## Backend change notification

`RendererEngineOptions` supports:

- `onBackendChanged?: (backend: 'webgpu') => void`
- `onRendererInvalidated?: (event: RendererInvalidationEvent) => void`

Behavior:

- `onBackendChanged` fires once on the first successful `start()` (and again only if `start()` is invoked after a `dispose()` that swapped the backend reference; in practice `'webgpu'` is the only value).
- Not fired when `start()` is called while already running.

`onRendererInvalidated` behavior:

- Fired when runtime state invalidates previously created renderer bindings/pipelines.
- Current reasons:
- `backend-changed` (`requiresSceneReinit: true`)
- `pipeline-layout-changed` (`requiresSceneReinit` depends on trigger — see below)
- `render-targets-recreated` (`requiresSceneReinit: false`)
- `device-lost` (`requiresSceneReinit: true`) — WebGPU device was lost; all GPU objects are invalid.
- Current WebGPU triggers:
- (Reserved.) `antiAliasing.webgpuMsaaSamples` is now fixed at `1` and no longer triggers a pipeline-layout invalidation.
- GPU device loss emits `device-lost` with `requiresSceneReinit: true`.
- Current resize trigger:
- Canvas resize recreates renderer targets and emits `render-targets-recreated` (throttled to avoid high-frequency spam during continuous resizing).
- Event payload includes:
- `reason`, `backend`, `generation`, `requiresSceneReinit`, optional `detail`.

## App integration pattern

Recommended pattern in host app code:

- Treat `'webgpu'` as the only backend and surface a clear error if `start()` rejects.
- Handle `onRendererInvalidated` events:
- When `requiresSceneReinit` is `true`, any example-owned GPU state (buffers, pipelines, bind groups, textures) is invalid and must be destroyed and recreated. CPU-side scene data (meshes, materials, animations) survives and does not need reloading.
- Examples that hold GPU state should null their state references on critical invalidation and rely on lazy initialization (e.g., in `beforeFrame`) to rebuild with the new device.
- Examples that delegate all GPU allocation to the renderer engine (e.g., `pointLights`, `sponza`, `draco`, `modelsAndMaterials`) do not need explicit reinit handling.

## Notes

- WebGPU is required. There is no longer a WebGL2 fallback path or injection-stage API.
- Reflections use probe/planar paths through the WebGPU post graph.
- For glass-like surfaces, use transparent alpha + Fresnel refraction material tuning.
- New GPU-advanced features should be implemented directly against the WebGPU pipeline.