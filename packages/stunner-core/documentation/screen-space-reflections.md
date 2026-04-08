# Screen Space Reflections (SSR)

Agent target: configure and reason about current SSR behavior in WebGPU.

## Source of truth

- Config schema: `packages/stunner-core/src/renderer/config/RendererConfig.ts`
- Runtime implementation: `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`

## Activation conditions

SSR commands run only when all are true:
- `reflections.mode = 'screenSpace'`
- `reflections.screenSpaceReflections.enabled = true`
- `reflections.screenSpaceReflections.experimentalEnabled = true`
- `reflections.screenSpaceReflections.stage >= 1`

## Stage semantics

- `stage = 0`: SSR disabled path
- `stage = 1`: SSR render pass path enabled
- `stage = 2`: SSR pass + history/copy integration path

## Tunable fields

- `quality`
- `maxSteps`
- `maxDistance`
- `thickness`
- `stride`
- `resolve`
- `roughnessCutoff`

All of the above live at `reflections.screenSpaceReflections`.

## Scope note

- SSR is explicitly gated as experimental by design.
- SSR is implemented in the WebGPU pipeline when `reflections.mode = 'screenSpace'`.
- WebGL2 deferred does not include an SSR stage; use probe/planar fallback via `reflections.mode = 'probe'`.
- For WebGL2 glass/transmission fallback, use transparent alpha + Fresnel refraction material tuning.
