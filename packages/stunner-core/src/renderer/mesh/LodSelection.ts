import type { LodChainEntry } from './SceneTypes';

/**
 * Pure helpers for the LOD subsystem. Kept side-effect free so the post
 * graph, factories, and host-side asset pipelines can share the same
 * selection logic.
 *
 * Distance arguments are *unscaled* world distances; callers are expected
 * to multiply by `RendererConfig.performance.lod.distanceMultiplier`
 * before invoking these helpers.
 */

/**
 * Pick the active LOD chain entry for a given camera-to-instance distance.
 *
 * Contract:
 * - Entries are assumed sorted by ascending `distance`. Authoring tools
 *   should normalize this; the helper is forgiving but does not sort.
 * - The first entry's `distance` is treated as the near-plane bucket; any
 *   distance below it still resolves to entry 0.
 * - Returns `null` when `chain` is empty or `undefined`, signalling the
 *   caller to fall back to the primary geometry.
 *
 * @param distance Camera-to-instance world distance (post-multiplier).
 * @param chain Optional LOD chain.
 */
export const selectLod = (
  distance: number,
  chain: readonly LodChainEntry[] | undefined,
): { index: number; entry: LodChainEntry } | null => {
  if (!chain || chain.length === 0) {
    return null;
  }
  let pickIndex = 0;
  for (let i = 0; i < chain.length; i += 1) {
    if (distance >= chain[i].distance) {
      pickIndex = i;
    } else {
      break;
    }
  }
  return { index: pickIndex, entry: chain[pickIndex] };
};

/**
 * Compute the linear fade alpha for a given camera distance.
 *
 * Returns `1` when `fadeStart` is undefined or the distance is closer
 * than the start. Returns `0` when the distance exceeds `fadeEnd`. The
 * caller is responsible for converting alpha into either an opacity
 * multiplier or a hard cull (alpha < epsilon).
 *
 * @param distance Camera-to-instance world distance (post-multiplier).
 * @param fadeStart Distance at which fade begins.
 * @param fadeEnd Distance at which the instance becomes fully invisible.
 */
export const computeFadeAlpha = (
  distance: number,
  fadeStart: number | undefined,
  fadeEnd: number | undefined,
): number => {
  if (fadeStart === undefined || fadeEnd === undefined || fadeEnd <= fadeStart) {
    return 1;
  }
  if (distance <= fadeStart) {
    return 1;
  }
  if (distance >= fadeEnd) {
    return 0;
  }
  return 1 - (distance - fadeStart) / (fadeEnd - fadeStart);
};

/**
 * Fade-cull threshold. Instances whose computed fade alpha is below this
 * are skipped at draw time rather than submitted with near-zero opacity.
 */
export const LOD_FADE_CULL_EPSILON = 1 / 256;
