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
- Example implementation: `stunner-demo/src/examples/crowdCompute.ts`

## Required checks

- Buffer layouts match shader locations.
- `instanceCount` reflects produced compute output size.
- `worldBounds` is provided for stable culling behavior.

## Multi-stage pattern (crowdCompute)

`stunner-demo/src/examples/crowdCompute.ts` demonstrates a two-stage pattern:

1. `pre-scene` simulation stage updates external instance data each frame.
2. `pre-composite` stylization stage (cel shading) reads scene/post resources and writes updated texture handles for downstream consumption.

The stylization stage also updates resource aliases (`dof`, `motion-blur`) after custom writes so later stages and custom tooling resolve the newest handles.

## Agent guidance

- Keep compute ownership external; renderer should consume, not own, simulation semantics.
- `gpuExternal` integration is WebGPU-only. WebGL2 fallback does not support compute stages or external GPU-driven draw sources.
- When a feature request depends on compute, implement a WebGPU-first path and a separate CPU-backed fallback for WebGL2, and document expected visual/performance degradation.

## GPU state reinit on invalidation

Examples that hold GPU state (`GPUBuffer`, `GPUComputePipeline`, `GPUBindGroup`, `GPUTexture`) must handle `onRendererInvalidated` events. When `requiresSceneReinit` is `true` (device loss, context loss, MSAA sample count change), all GPU objects are invalid.

Recommended pattern:

- Register `onRendererInvalidated` in `engineOptions`.
- When `event.requiresSceneReinit` is true, destroy existing GPU state and set the state reference to `null`.
- Rely on lazy initialization in `beforeFrame` to rebuild state with the new device on the next frame.
- CPU-side data (loaded assets, simulation state arrays) survives and does not need reloading.

Both `flocking.ts` and `crowdCompute.ts` demonstrate this pattern.
