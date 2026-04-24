# Renderer Metrics API

Agent target: read lightweight CPU frame metrics and pass timings.

## Source of truth

- `packages/stunner-core/src/renderer/metrics/RendererMetrics.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts` (`getLatestFrameMetrics()`)

## Captured data

- `frameIndex`
- `frameIntervalMs` — wall time between successive `requestAnimationFrame` callbacks. Tracks the panel refresh rate when JS is keeping up; **does not** detect GPU back-pressure.
- `frameTimeMs` — CPU wall time spent inside `loop()` (record + submit). Small `frameTimeMs` with large `frameIntervalMs` means CPU is fast but rAF is throttled.
- `gpuFrameTimeMs` — GPU wall time per submit, measured by `device.queue.onSubmittedWorkDone()` (resolves one or more frames after submit, so the value attached to a given frame lags by ~1 frame; `0` until the first probe resolves). Use this to detect the "60 fps reported, 20 fps presented" case: when `gpuFrameTimeMs > frameIntervalMs` the GPU is the bottleneck and the effective presented rate is `1000 / gpuFrameTimeMs`. Consumers compute `presentedFps = 1000 / max(frameIntervalMs, gpuFrameTimeMs)`.
- `passTimings[]` with `{ passName, cpuTimeMs }`

## Store API

- `addFrame(metrics)` — O(1) ring buffer insertion; no array growth.
- `latest()` — returns the most recently added frame.
- `averageFrameTime(lastN?)` — iterates backward from the ring head.
- `snapshot()` — returns an ordered copy of the ring buffer (oldest to newest).

## Implementation notes

- The store uses a fixed-capacity ring buffer (`maxHistory` slots) to avoid per-frame array allocations.
- `addFrame` writes at the current head index and advances, overwriting the oldest entry when full.

## Scope note

- Metrics are CPU-side timing only.
