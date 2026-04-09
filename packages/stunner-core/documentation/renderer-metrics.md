# Renderer Metrics API

Agent target: read lightweight CPU frame metrics and pass timings.

## Source of truth

- `packages/stunner-core/src/renderer/metrics/RendererMetrics.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts` (`getLatestFrameMetrics()`)

## Captured data

- `frameIndex`
- `frameIntervalMs`
- `frameTimeMs`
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
