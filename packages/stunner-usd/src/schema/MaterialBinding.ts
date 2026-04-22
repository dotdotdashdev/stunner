// MaterialBindingAPI — resolve direct + collection-based material bindings on
// a prim, with `material:purpose` precedence (full > preview > all).
//
// USD spec §UsdShade/MaterialBindingAPI.

import type { ComposedPrim } from '../compose/PrimIndex';

export type ResolvedBinding = {
  /** Material prim path. */
  materialPath: string;
  /** `'allPurpose'`, `'preview'`, or `'full'`. */
  purpose: string;
  /** Source prim path where the binding was authored (for diagnostics). */
  sourcePath: string;
};

const BINDING_PROPS: Array<{ name: string; purpose: string }> = [
  { name: 'material:binding:full', purpose: 'full' },
  { name: 'material:binding:preview', purpose: 'preview' },
  { name: 'material:binding', purpose: 'allPurpose' },
];

/**
 * Walk the prim and its ancestors looking for the strongest applicable
 * material binding for `preferredPurpose` (default `'full'`). Falls back to
 * `'allPurpose'` then to a parent binding.
 */
export const resolveMaterialBinding = (
  prim: ComposedPrim,
  ancestors: ReadonlyArray<ComposedPrim>,
  preferredPurpose: 'full' | 'preview' = 'full',
): ResolvedBinding | undefined => {
  const order = preferredPurpose === 'full'
    ? ['full', 'preview', 'allPurpose']
    : ['preview', 'full', 'allPurpose'];

  const tryAt = (p: ComposedPrim): ResolvedBinding | undefined => {
    for (const purposeName of order) {
      const binding = BINDING_PROPS.find((b) => b.purpose === purposeName);
      if (!binding) continue;
      const rel = p.properties.get(binding.name);
      if (!rel || rel.kind !== 'relationship' || !rel.targets || rel.targets.length === 0) continue;
      return { materialPath: rel.targets[0]!, purpose: binding.purpose, sourcePath: p.path };
    }
    return undefined;
  };

  const direct = tryAt(prim);
  if (direct) return direct;
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const at = tryAt(ancestors[i]!);
    if (at) return at;
  }
  return undefined;
};
