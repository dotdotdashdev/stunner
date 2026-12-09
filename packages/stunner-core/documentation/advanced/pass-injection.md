# Advanced API: WebGPU Stage Injection

Agent target: insert custom WebGPU work into deterministic points of the internal pipeline.

For a fullscreen effect, start with the [`stunner-custom-post` skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-custom-post). It uses the Crowd and City examples to show which textures the composite pass reads and how to send the effect's output there.

## Source of truth

- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts`
- Types: `WebGpuStage`, `WebGpuStageContext`, `WebGpuStageInjectionPoint`

## Injection points

- `pre-scene` runs before scene geometry is drawn. Additional views can run this stage in the same frame.
- `pre-post` runs after opaque and transparent scene rendering and before the built-in post-processing passes.
- `pre-composite` runs after built-in post-processing and before final color grading, anti-aliasing, and presentation. Composite binds the original `dof` and `motion-blur` views before this stage. Copy into those textures to change what composite receives.

## Stage fields

- `name`
- `injectionPoint`
- `order` (optional)
- `reads` / `writes` resource contracts (optional)
- `execute(context)`

## Failure policy

- `skip-stage`
- `fail-fast`

## Engine options for stage operations

- `RendererEngineOptions.webGpuStageCpuBudgetMs`: optional CPU-time warning threshold (milliseconds) per stage execution. When set and a stage exceeds the threshold, runtime logs a warning and continues.
- `RendererEngineOptions.webGpuWarnOnExternalLayoutMismatch`: enables warnings when external instance buffer layouts do not match expected shader contracts. Intended for `gpuExternal` integration diagnostics; does not disable rendering by itself.

## Agent guidance

- Prefer `skip-stage` for resilient tool workflows.
- Use explicit `reads/writes` contracts for easier diagnostics.
