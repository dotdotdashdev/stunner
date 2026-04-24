# Performance Controls

Agent target: cap the renderer's frame rate, toggle vsync, and understand
how frame skipping interacts with animation, camera interpolation, and
simulation.

## Source of truth

- `packages/stunner-core/src/renderer/config/RendererConfig.ts`
  (`PerformanceConfig`, `PERFORMANCE_DEFAULTS`)
- `packages/stunner-core/src/renderer/RendererEngine.ts`
  (`loop`, `scheduleNextFrame`)
- `packages/stunner-react/src/hud/RendererHud.tsx` (Performance disclosure)
- `packages/stunner-react/src/hud/SettingsIO.ts` (`PanelSettings.performance`)

## Schema

`RendererConfig.performance: PerformanceConfig`:

- `vsync` (`boolean`, default `true`)
- `targetFps` (`number`, default `240`, integer in `[5, 240]`)

Defaults are shared by every preset (`low`/`medium`/`high`/`ultra`) so
quality changes never silently relax the cap.

## Scheduler behavior

The engine's frame loop is dispatched by `scheduleNextFrame()`:

- `vsync === true` → `requestAnimationFrame`. Frames align to the
  display's vertical-sync interval. This is the standard browser
  behavior and the recommended default for production.
- `vsync === false` → a `MessageChannel` microtask hop. The next frame
  runs as soon as the runtime returns to the event loop, with no
  vblank alignment. Use this for benchmarking, headless capture,
  or workloads where you want to know the device's true throughput.
  Expect tearing on display.

`targetFps` applies in either mode. The loop checks
`timestamp - lastRenderedTimestamp` against `1000 / targetFps - 0.5 ms`
on every tick; ticks that fire too soon reschedule themselves
**without recording a frame** and the elapsed time is folded into the
next rendered frame's `deltaTimeMs`. The half-millisecond tolerance
prevents a 60 fps cap on a 60 Hz display from dropping every other
frame to scheduler jitter.

## Time-based motion is preserved

Because `targetFps` lengthens the `deltaTimeMs` passed into each
render, all motion that is already time-based scales correctly:

- **Camera interpolation.** `Camera.applyInterpolationStep(dt)` uses
  `1 - (1 - speed) ^ (dt * REFERENCE_FRAME_HZ)`, which is
  frame-rate-independent: a `0.333` speed reaches the same fraction of
  the gap per wall-clock second whether dt is 1/60 s or 1/30 s.
- **Keyboard movement / look.** `KeyboardController` multiplies
  `moveSpeed` and `lookSpeed` by `deltaSeconds`, so a 30 fps cap moves
  the camera the same world-space distance per second as 60 fps.
- **Fluid surface.** `FluidSurface` reads `timeSeconds` (not a
  per-step accumulator) and recomputes its spectrum from absolute
  time, so wave phase, wind drift, and foam evolve in wall-clock time
  regardless of cap.
- **Frame hooks (`beforeFrame` / `afterFrame`).** Receive the same
  `deltaTimeMs` the renderer used. Hooks that integrate position,
  rotation, or particle state should multiply by `deltaTimeMs` to stay
  cap-independent. Hooks that key off `timeSeconds` need no change.
- **glTF animation playback.** Driven by hook-level `deltaTimeMs`
  and remains correct as long as the hook respects it.

If you author a new system that accumulates per-frame state, use
`hookContext.deltaTimeMs` (or `timeSeconds` for absolute-time
quantities). Do **not** assume a fixed 60 Hz step.

## Mode-switching at runtime

`RendererEngine.updateConfig` accepts a new `RendererConfig` at any
time. The next call to `scheduleNextFrame` reads the live `performance`
block, so flipping `vsync` or changing `targetFps` takes effect on the
following frame. A scheduler generation token guards against the
previous scheduler firing into the new mode and producing two parallel
loops.

## HUD integration

`RendererHud` exposes a `Performance` disclosure (alphabetical, between
`Motion Blur` and `Reflections`) with:

- A `V-Sync` checkbox bound to `panelSettings.performance.vsync`.
- A `Target FPS` slider bound to `panelSettings.performance.targetFps`,
  default bounds `{ min: 5, max: 240, step: 1 }`.

Both controls flow through the standard panel settings pipeline:
imports/exports under `panelSettings.performance`, individual slider
export under id `performance-target-fps`, individual checkbox export
under id `performance-vsync`, and full-section export via the
`Performance` disclosure header export icon.

## Settings JSON

```jsonc
{
  "panelSettings": {
    "performance": {
      "vsync": true,
      "targetFps": 60
    }
  }
}
```

Partial payloads (only `vsync` or only `targetFps`) merge over current
state. Per-example settings under
`stunner-demo/public/settings/*.json` ship with the defaults
explicitly so the section round-trips through the export/import path.

## Diagnostic tips

- The HUD `FPS (Present / Tick)` cell distinguishes presented rate
  from scheduler tick rate (see `renderer-metrics.md`). With a
  `targetFps` cap you should see both numbers settle near the cap.
- Setting `targetFps = 5` is the easiest way to verify time-based
  motion is correct: animations should look like a low frame rate but
  cover the same world-space distance per wall-clock second as full
  speed.
- `vsync: false` plus a low `targetFps` (e.g. 30) is a useful
  battery-saver mode for mobile preview; the renderer no longer waits
  on vblank, but the cap still throttles work.

## Failover interaction

`performance.targetFps` is independent of the failover policy
(`failover-policy.md`). Failover compares `avgFrameTimeMs` against the
renderer's frame budget; capping `targetFps` lengthens both
`frameIntervalMs` and the GPU's idle window, but does **not** change
the per-frame work budget that drives quality downgrades.
