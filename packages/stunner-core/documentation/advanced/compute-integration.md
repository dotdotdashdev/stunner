# Advanced API: External Compute Integration

Agent target: integrate bespoke compute simulation with renderer-owned presentation.

The [`stunner-compute` skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-compute) includes a runnable particle fountain that uses one compute step and a `gpuExternal` draw source for up to 100,000 instances.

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

1. A `pre-scene` simulation stage updates external instance data. Gate the dispatch by `context.frameIndex` to run it once per frame, including when render-to-texture or another view runs the stage again.
2. Optional secondary stages (e.g. stylization at `pre-composite`) read scene/post resources and write updated texture handles for downstream consumption.

Injected stages can publish new resource handles for later injected stages. The built-in composite uses views it bound before `pre-composite`, so copy a late color effect into the original `dof` and `motion-blur` textures. See [WebGPU stage injection](pass-injection.md).

## Agent guidance

- Keep compute ownership external; renderer should consume, not own, simulation semantics.

## GPU state reinit on invalidation

Examples that hold GPU state (`GPUBuffer`, `GPUComputePipeline`, `GPUBindGroup`, `GPUTexture`) must handle `onRendererInvalidated` events. When `requiresSceneReinit` is `true`, discard references to GPU objects from the previous device generation.

Recommended pattern:

- Register `onRendererInvalidated` in `engineOptions`.
- When `event.requiresSceneReinit` is true, destroy existing GPU state and set the state reference to `null`.
- On `device-lost`, have the host replace the engine. Rebuild the GPU state lazily in `beforeFrame` after the replacement engine starts.
- CPU-side data (loaded assets, simulation state arrays) survives and does not need reloading.

Both `flocking.ts` and `hills/index.ts` demonstrate this pattern.
