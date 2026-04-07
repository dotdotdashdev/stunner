# Advanced API: External Compute Integration

Agent target: integrate bespoke compute simulation with renderer-owned presentation.

## Core pattern

1. Register frame hooks for timing/state sync.
2. Register one or more WebGPU stages for compute dispatch.
3. Expose compute outputs through `SceneInstancedMesh.drawSource` in `gpuExternal` mode.

## Source of truth

- `packages/stunner-core/src/renderer/RendererEngine.ts`
- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
- `packages/stunner-core/src/renderer/mesh/SceneTypes.ts`
- Example implementation: `stunner-demo/src/examples/flocking.ts`

## Required checks

- Buffer layouts match shader locations.
- `instanceCount` reflects produced compute output size.
- `worldBounds` is provided for stable culling behavior.

## Agent guidance

- Keep compute ownership external; renderer should consume, not own, simulation semantics.
- `gpuExternal` integration is WebGPU-only. WebGL2 fallback does not support compute stages or external GPU-driven draw sources.
- When a feature request depends on compute, implement a WebGPU-first path and a separate CPU-backed fallback for WebGL2, and document expected visual/performance degradation.
