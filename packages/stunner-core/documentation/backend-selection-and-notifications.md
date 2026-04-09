# Backend Selection And Notifications

Agent target: understand how backend selection resolves and how to observe backend transitions from app code.

## Source of truth

- `packages/stunner-core/src/renderer/RendererEngine.ts`
- `RendererEngineOptions`
- `RendererEngine.start()`

## Backend selection inputs

`RendererEngineOptions` supports:

- `webGpuOnly?: boolean`
- `webGl2Only?: boolean`
- `preferredBackend?: 'webgpu' | 'webgl2'`

Selection order in `start()`:

- `webGpuOnly`: attempt WebGPU only and fail hard if unavailable.
- `webGl2Only`: attempt WebGL2 only and fail hard if unavailable.
- `preferredBackend: 'webgl2'`: try WebGL2 first, then WebGPU fallback.
- `preferredBackend: 'webgpu'`: try WebGPU first, then WebGL2 fallback.
- no preference: try WebGPU first, then WebGL2 fallback.

## Backend change notification

`RendererEngineOptions` now supports:

- `onBackendChanged?: (backend: 'webgpu' | 'webgl2') => void`
- `onRendererInvalidated?: (event: RendererInvalidationEvent) => void`

Behavior:

- Fired by `start()` when the resolved backend differs from the previous backend value.
- Fired on initial backend resolution during first successful startup.
- Not fired when `start()` is called while already running with the same backend.

`onRendererInvalidated` behavior:

- Fired when runtime state invalidates previously created renderer bindings/pipelines.
- Current reasons:
	- `backend-changed` (`requiresSceneReinit: true`)
	- `pipeline-layout-changed` (`requiresSceneReinit` depends on trigger — see below)
	- `render-targets-recreated` (`requiresSceneReinit: false`)
	- `device-lost` (`requiresSceneReinit: true`) — WebGPU device was lost; all GPU objects are invalid.
	- `context-lost` (`requiresSceneReinit: true`) — WebGL2 context was lost; all GL state is invalid.
- Current WebGPU triggers:
	- Changing `antiAliasing.webgpuMsaaSamples` recreates scene pipelines and emits `pipeline-layout-changed` with `requiresSceneReinit: true` because existing bind groups and pipeline layouts are invalidated.
	- GPU device loss emits `device-lost` with `requiresSceneReinit: true`.
- Current WebGL2 triggers:
	- Canvas `webglcontextlost` emits `context-lost` with `requiresSceneReinit: true`.
	- Canvas `webglcontextrestored` logs recovery.
- Current resize trigger:
	- Canvas resize recreates renderer targets and emits `render-targets-recreated` (throttled to avoid high-frequency spam during continuous resizing).
- Event payload includes:
	- `reason`, `backend`, `generation`, `requiresSceneReinit`, optional `detail`.

## App integration pattern

Recommended pattern in host app code:

- Track active backend from `onBackendChanged`.
- If backend changes after initial boot, remount renderer host state and re-apply per-example settings.
- Keep UI/backend selectors synchronized by treating active backend as runtime truth.
- Handle `onRendererInvalidated` events:
	- When `requiresSceneReinit` is `true`, any example-owned GPU state (buffers, pipelines, bind groups, textures) is invalid and must be destroyed and recreated. CPU-side scene data (meshes, materials, animations) survives and does not need reloading.
	- Examples that hold GPU state should null their state references on critical invalidation and rely on lazy initialization (e.g., in `beforeFrame`) to rebuild with the new device.
	- Examples that delegate all GPU allocation to the renderer engine (e.g., `pointLights`, `sponza`, `draco`, `modelsAndMaterials`) do not need explicit reinit handling.

## Notes

- Backend selection can differ from requested preference due to capability fallback.
- WebGL2 now routes through a dedicated deferred fallback pipeline (`renderer/webgl2/`) as the sole active runtime path.
- The WebGL2 fallback path intentionally does not support compute-driven `gpuExternal` draw sources.
- Feature parity is approximate, not exact. WebGL2 and WebGPU now use probe/planar reflection paths for runtime reflections.
- For WebGL2 glass-like surfaces, use transparent alpha + Fresnel refraction material tuning as the fallback path.
- WebGL2 supports a `pre-composite` injection stage list via `RendererEngineOptions.webGl2Stages` for bespoke fallback effects.
- When implementing new GPU-advanced features, agents should implement a WebGPU-first path and a separate WebGL2 fallback path, then document the expected visual/performance reduction on fallback.