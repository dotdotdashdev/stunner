---
name: stunner-compute
description: Run a WebGPU compute simulation in a Stunner app and render its output as GPU-driven instances. Use for particles, crowds or flocks with external buffers, pre-scene simulation stages, instance buffer layouts, and GPU resource lifecycle.
---

# Simulate and draw GPU instances with Stunner

1. Start with a normal Stunner scene and a small, low-poly instanced mesh. Use `gpuExternal` when compute produces the existing instance data on the GPU. Keep simulation ownership in the app and use `RendererEngineOptions.webGpuStages` to register a `pre-scene` stage before starting the renderer.
2. Allocate simulation and draw buffers for a known capacity. Only the buffers shared with rendering need both `STORAGE` and `VERTEX` usage. Match the WGSL records, byte strides, and shader locations of the installed renderer's standard instanced profile. Update the external draw source's `instanceCount` before the render pass, keep it within capacity, and supply bounds that enclose the full simulated volume if the batch is culled.
3. Use one compute invocation per particle. Guard rounded-up dispatches against the active count before indexing a buffer. If an invocation reads and writes only its own record, it can update in place. If the update needs neighbors' previous state, use separate read and write buffers and swap them after the step. Pass a small set of uniform values for time, count, and controls; leave per-particle records on the GPU.
4. Encode compute on the provided `context.encoder` before scene drawing. Use `context.deltaTimeMs / 1000` with a bounded time step for stability. Stunner can run `pre-scene` for more than one view in a single frame, so gate the simulation step by `context.frameIndex`. All views can draw the result of that one step.
5. Create GPU state lazily when the renderer's device is available. Dispose app-owned buffers on teardown and clear the cached state on an invalidation with `requiresSceneReinit`. Rebuild and republish the instance bindings on the next ready frame. For a normal resize, keep simulation state and let the renderer resize its own targets.
6. Start with a small active count, then increase toward the target while checking layout warnings and frame timings. Compare the same camera, render scale, and lighting settings. The injected stage's CPU timing measures encoding work; GPU queue completion estimates whole-frame pressure and cannot isolate compute time by itself.

## References

- [Particle fountain](references/particle-fountain.md) is a runnable starter with 10,000, 50,000, and 100,000 particles, pause, reset, and timings.
- Read `advanced/compute-integration.md`, `advanced/draw-sources.md`, and `advanced/agent-external-particles-workflow.md` in the installed core package's `documentation/` directory. Check the installed layout before adapting a new profile.
- [Flocking](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/flocking.ts) adds neighbor sampling and separate read/write state buffers. Use that as a next step when particles need to interact with each other.
