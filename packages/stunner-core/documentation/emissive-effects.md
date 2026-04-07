# Emissive Effects

Agent target: control and reason about emissive accumulation/trail behavior in the WebGPU post path.

## Source of truth

- `packages/stunner-core/src/renderer/config/RendererConfig.ts`
- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
- `packages/stunner-react/src/hud/RendererHud.tsx`

## Config surface

`RendererConfig.emissiveEffects` fields:

- `enabled`: master toggle for emissive accumulation.
- `trailLength`: history retention factor (`0` to `0.9995`).
- `blur`: accumulation blur amount (`0` to `4`).
- `boost`: emissive gain multiplier (`0` to `30`).

## Pipeline behavior

- WebGPU path runs an `emissive-effects-accumulation` stage after main post passes and before composite.
- The stage ping-pongs between two history targets (`emissiveAccumA`/`emissiveAccumB`).
- History is only treated as valid once initialization has happened with emissive effects enabled.
- Composite samples both the current emissive target and accumulated emissive history.

## Debug support

- `clustered.debugView` supports `emissive` in addition to `off`, `clusters`, `lights`, and `shadows`.
- Use emissive debug view to verify emissive content and accumulation contribution.

## Runtime HUD support

`RendererHud` exposes an **Emissive Effects** section with:

- enable toggle
- trail length
- blur
- boost

## Agent guidance

- If emissive effects appear unstable, first validate `trailLength` bounds and history initialization behavior.
- Keep emissive tuning changes isolated from bloom changes while troubleshooting.
