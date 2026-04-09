# Post-Processing Graph Integration

Agent target: understand the CPU-side post graph reference flow and where it is (and is not) used.

## Source of truth

- `packages/stunner-core/src/renderer/post/PostProcessingGraph.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts`

## What this graph does

- Evaluates post modules in deterministic order using renderer config and frame inputs.
- Produces pass timing data for metrics.
- Stores pass outputs in frame resources.

## Scope notes

- This is not the WebGPU render-pass implementation.
- This graph is not wired into `RendererEngine` runtime execution for either backend.
- WebGPU production path is implemented in `WebGpuPostGraph.ts`.
- WebGL2 runtime path is implemented in `webgl2/WebGl2DeferredPipeline.ts`.
