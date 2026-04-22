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
- Example implementation: `stunner-demo/src/examples/hills/index.ts`

## Required checks

- Buffer layouts match shader locations.
- `instanceCount` reflects produced compute output size.
- `worldBounds` is provided for stable culling behavior.

## Multi-stage pattern

The `flocking` and `hills` examples each demonstrate the multi-stage pattern:

1. `pre-scene` simulation stage updates external instance data each frame.
2. Optional secondary stages (e.g. stylization at `pre-composite`) read scene/post resources and write updated texture handles for downstream consumption.

When a stage rewrites a post-process resource it should also update the resource aliases (`dof`, `motion-blur`) after custom writes so later stages and custom tooling resolve the newest handles.

## Agent guidance

- Keep compute ownership external; renderer should consume, not own, simulation semantics.
- `gpuExternal` integration is WebGPU-only. WebGL2 fallback does not support compute stages or external GPU-driven draw sources.
- When a feature request depends on compute, implement a WebGPU-first path and a separate CPU-backed fallback for WebGL2, and document expected visual/performance degradation.

## GPU state reinit on invalidation

Examples that hold GPU state (`GPUBuffer`, `GPUComputePipeline`, `GPUBindGroup`, `GPUTexture`) must handle `onRendererInvalidated` events. When `requiresSceneReinit` is `true` (device loss, context loss), all GPU objects are invalid.

Recommended pattern:

- Register `onRendererInvalidated` in `engineOptions`.
- When `event.requiresSceneReinit` is true, destroy existing GPU state and set the state reference to `null`.
- Rely on lazy initialization in `beforeFrame` to rebuild state with the new device on the next frame.
- CPU-side data (loaded assets, simulation state arrays) survives and does not need reloading.

Both `flocking.ts` and `hills/index.ts` demonstrate this pattern.
