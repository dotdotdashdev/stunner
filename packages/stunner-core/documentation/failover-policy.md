# Failover Policy API

Agent target: use this policy to move quality preset up or down based on frame budget and overflow signals.

## Source of truth

- `packages/stunner-core/src/renderer/quality/FailoverPolicy.ts`
- Function: `evaluateFailover(input, state?)`

## Inputs

- `currentPreset`
- `avgFrameTimeMs`
- `shadowOverflowCount`
- `clusterOverflowCount`
- `deviceClass`: `desktop | laptop | mobile`

## Output

- `nextPreset`
- `reason`
- `appliedConfig` (from `createRendererConfig(nextPreset)`)

## Behavior notes

- `custom` is clamped to `high` for policy progression.
- Preset order is `low -> medium -> high -> ultra`.
- Overflow or sustained over-budget frame time can reduce preset.
- Sustained headroom can raise preset.

## Hysteresis (recommended)

- Pass an optional `FailoverState` object (initially `{}`) and reuse it across calls to enable hysteresis.
- With state: a downgrade requires a short streak of overshoot samples; an upgrade requires a longer streak of headroom samples; after any transition, a cooldown blocks further transitions for a number of samples.
- A resource overflow (`shadowOverflowCount > 0` or `clusterOverflowCount > 0`) bypasses the dwell counter and can downgrade immediately, but still respects the post-transition cooldown.
- Without state, the policy retains the original eager behavior — any single sample can flip the preset. Existing call sites that omit the state argument keep their current semantics.
