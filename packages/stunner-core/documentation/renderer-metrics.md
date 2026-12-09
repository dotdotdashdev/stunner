# Renderer Metrics API

Agent target: read CPU frame and pass timings and estimate GPU queue latency.

## Source of truth

- `packages/stunner-core/src/renderer/metrics/RendererMetrics.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts` (`getLatestFrameMetrics()`)

## Captured data

- `frameIndex`
- `frameIntervalMs` — elapsed time between rendered frames. With an FPS cap, skipped `requestAnimationFrame` callbacks contribute to the next rendered frame's interval.
- `frameTimeMs` — CPU wall time spent on the frame update, encoding, and submission. Compare it with `frameIntervalMs` to see how much of the interval CPU work occupies.
- `gpuFrameTimeMs` — elapsed wall time from queue submission to completion, sampled asynchronously with `device.queue.onSubmittedWorkDone()`. The value reflects earlier submissions and is `0` until the first result. It includes queued work and callback latency. The HUD uses `1000 / max(frameIntervalMs, gpuFrameTimeMs)` as an estimate of the effective frame rate.
- `passTimings[]` with `{ passName, cpuTimeMs }`

## Store API

- `addFrame(metrics)` — O(1) ring buffer insertion; no array growth.
- `latest()` — returns the most recently added frame.
- `averageFrameTime(lastN?)` — iterates backward from the ring head.
- `snapshot()` — returns an ordered copy of the ring buffer (oldest to newest).

## Implementation notes

- The store uses a fixed-capacity ring buffer (`maxHistory` slots) to avoid per-frame array allocations.
- `addFrame` writes at the current head index and advances, overwriting the oldest entry when full.

- Per-pass timings measure CPU work. Use GPU timestamp queries for GPU pass profiling.
