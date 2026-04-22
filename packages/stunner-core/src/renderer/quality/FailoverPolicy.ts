import {
  createRendererConfig,
  type QualityPreset,
  type RendererConfig,
} from '../config/RendererConfig';
type DeviceClass = 'desktop' | 'laptop' | 'mobile';
export type FailoverInput = {
  currentPreset: QualityPreset;
  avgFrameTimeMs: number;
  shadowOverflowCount: number;
  clusterOverflowCount: number;
  deviceClass: DeviceClass;
};
export type FailoverDecision = {
  nextPreset: QualityPreset;
  reason: string;
  appliedConfig: RendererConfig;
};
/**
 * Optional state object that introduces hysteresis to {@link evaluateFailover}.
 *
 * Pass the same instance to every call to enable:
 *  - **Sample dwell**: a downgrade requires several consecutive samples that
 *    breach the budget, so a single noisy frame won't drop the preset.
 *  - **Asymmetric upgrade**: raising the preset requires a longer streak of
 *    headroom than dropping it requires of overshoot, since upgrades cost
 *    more (re-allocations, re-uploads) than they save.
 *  - **Cooldown**: after a transition, the policy waits a minimum number of
 *    samples before considering another, preventing oscillation between
 *    presets when the new preset's frame time hovers near the boundary.
 *
 * If no state is provided, the policy retains the original eager behavior:
 * any single overshoot / headroom sample can flip the preset. Pass an empty
 * object (`{}`) to opt in with default thresholds, or seed the counters
 * yourself.
 */
export type FailoverState = {
  /** Consecutive samples that have voted for a downgrade. */
  consecutiveOvershoot?: number;
  /** Consecutive samples that have voted for an upgrade. */
  consecutiveHeadroom?: number;
  /** Samples remaining before a new transition is permitted. */
  cooldownSamples?: number;
};
const ORDERED_PRESETS: QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
/**
 * Number of consecutive overshoot samples required to drop the preset. Tuned
 * to ~50 ms of evidence at 60 Hz before reacting; lower than the upgrade
 * threshold because dropping quality protects the user from a stutter cliff.
 */
const DOWNGRADE_SAMPLE_DWELL = 3;
/**
 * Number of consecutive headroom samples required to raise the preset.
 * Larger than the downgrade dwell to avoid greedy upgrades on transient idle
 * frames that would immediately re-trip the downgrade path.
 */
const UPGRADE_SAMPLE_DWELL = 8;
/**
 * Samples to wait after a transition before allowing the next one. At 60 Hz
 * this is roughly one second of stable rendering, which gives the new
 * preset's resource allocations a chance to settle before being re-evaluated.
 */
const TRANSITION_COOLDOWN_SAMPLES = 60;
const clampPreset = (preset: QualityPreset): QualityPreset => {
  if (preset === 'custom') {
    return 'high';
  }
  return preset;
};
const presetIndex = (preset: QualityPreset): number => {
  return ORDERED_PRESETS.indexOf(clampPreset(preset));
};
const resolveFrameBudget = (deviceClass: DeviceClass): number => {
  if (deviceClass === 'mobile') {
    return 20;
  }
  if (deviceClass === 'laptop') {
    return 18;
  }
  return 16.7;
};
export const evaluateFailover = (
  input: FailoverInput,
  state?: FailoverState,
): FailoverDecision => {
  const frameBudget = resolveFrameBudget(input.deviceClass);
  const currentIndex = presetIndex(input.currentPreset);
  const hasOverflow = input.shadowOverflowCount > 0 || input.clusterOverflowCount > 0;
  const overBudget = input.avgFrameTimeMs > frameBudget * 1.1;
  const hasHeadroom =
    !hasOverflow &&
    input.avgFrameTimeMs < frameBudget * 0.72 &&
    currentIndex < ORDERED_PRESETS.length - 1;
  const wantsDowngrade = (hasOverflow || overBudget) && currentIndex > 0;

  // Advance hysteresis counters whenever a state object is provided. Without
  // state we fall through to the original eager behavior for backward compat.
  if (state) {
    state.consecutiveOvershoot = wantsDowngrade ? (state.consecutiveOvershoot ?? 0) + 1 : 0;
    state.consecutiveHeadroom = hasHeadroom ? (state.consecutiveHeadroom ?? 0) + 1 : 0;
    if ((state.cooldownSamples ?? 0) > 0) {
      state.cooldownSamples = (state.cooldownSamples ?? 0) - 1;
    }
  }

  const inCooldown = state ? (state.cooldownSamples ?? 0) > 0 : false;
  // Resource overflow always trumps the dwell counter — it indicates we are
  // dropping data on the floor this frame, not merely running slow.
  const downgradeDwellSatisfied =
    !state || hasOverflow || (state.consecutiveOvershoot ?? 0) >= DOWNGRADE_SAMPLE_DWELL;
  const upgradeDwellSatisfied =
    !state || (state.consecutiveHeadroom ?? 0) >= UPGRADE_SAMPLE_DWELL;

  if (wantsDowngrade && downgradeDwellSatisfied && !inCooldown) {
    const nextPreset = ORDERED_PRESETS[currentIndex - 1];
    const reason = hasOverflow
      ? 'Resource overflow detected; reducing quality preset.'
      : 'Frame time above budget; reducing quality preset.';
    if (state) {
      state.consecutiveOvershoot = 0;
      state.consecutiveHeadroom = 0;
      state.cooldownSamples = TRANSITION_COOLDOWN_SAMPLES;
    }
    return {
      nextPreset,
      reason,
      appliedConfig: createRendererConfig(nextPreset),
    };
  }
  if (hasHeadroom && upgradeDwellSatisfied && !inCooldown) {
    const nextPreset = ORDERED_PRESETS[currentIndex + 1];
    if (state) {
      state.consecutiveOvershoot = 0;
      state.consecutiveHeadroom = 0;
      state.cooldownSamples = TRANSITION_COOLDOWN_SAMPLES;
    }
    return {
      nextPreset,
      reason: 'Performance headroom available; raising quality preset.',
      appliedConfig: createRendererConfig(nextPreset),
    };
  }
  const stablePreset = clampPreset(input.currentPreset);
  return {
    nextPreset: stablePreset,
    reason: 'Quality preset remains stable.',
    appliedConfig: createRendererConfig(stablePreset),
  };
};
