// List-op composition (USD spec §6.6, §10.6).
//
// A list-op may be either an *explicit* list (which replaces any weaker
// opinion) or a *composable* set of (added/prepended/appended/deleted/ordered)
// edits applied to the weaker result.
//
// Renamed to `composeListOpStrengths` to avoid colliding with the per-arc
// helper `composeListOp` exported from `usda/Values`.

import type { UsdListOp } from '../model';

export const composeListOpStrengths = <T>(
  weaker: ReadonlyArray<T>,
  stronger: UsdListOp<T> | undefined,
  equals: (a: T, b: T) => boolean = Object.is,
): T[] => {
  if (!stronger) return weaker.slice();
  if (stronger.form === 'explicit') return stronger.explicit.slice();
  let result = weaker.slice();
  if (stronger.deleted && stronger.deleted.length > 0) {
    result = result.filter((x) => !stronger.deleted!.some((d) => equals(x, d)));
  }
  if (stronger.prepended && stronger.prepended.length > 0) {
    const prep = stronger.prepended.filter((x) => !result.some((y) => equals(x, y)));
    result = [...prep, ...result];
  }
  if (stronger.appended && stronger.appended.length > 0) {
    const app = stronger.appended.filter((x) => !result.some((y) => equals(x, y)));
    result = [...result, ...app];
  }
  if (stronger.ordered && stronger.ordered.length > 0) {
    const orderedExisting = stronger.ordered.filter((x) => result.some((y) => equals(x, y)));
    const remaining = result.filter((x) => !orderedExisting.some((y) => equals(x, y)));
    result = [...orderedExisting, ...remaining];
  }
  return result;
};

/** Reduce an array of (weakest → strongest) list-ops into a flat list. */
export const reduceListOps = <T>(
  ops: ReadonlyArray<UsdListOp<T> | undefined>,
  equals: (a: T, b: T) => boolean = Object.is,
): T[] => {
  let acc: T[] = [];
  for (const op of ops) acc = composeListOpStrengths(acc, op, equals);
  return acc;
};
