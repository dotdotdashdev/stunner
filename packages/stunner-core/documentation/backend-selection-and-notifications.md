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

Behavior:

- Fired by `start()` when the resolved backend differs from the previous backend value.
- Fired on initial backend resolution during first successful startup.
- Not fired when `start()` is called while already running with the same backend.

## App integration pattern

Recommended pattern in host app code:

- Track active backend from `onBackendChanged`.
- If backend changes after initial boot, remount renderer host state and re-apply per-example settings.
- Keep UI/backend selectors synchronized by treating active backend as runtime truth.

## Notes

- Backend selection can differ from requested preference due to capability fallback.
- WebGL2 runs a reduced feature path versus WebGPU in this project.