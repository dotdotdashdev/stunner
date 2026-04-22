// PrimIndex — composes prim opinions across a layer stack and applied
// composition arcs (references, payloads, inherits, specializes, variants).
//
// LIVERPS strength order (USD spec §10.6.2):
//   L  - Local opinions (root layer + sublayers)
//   I  - Inherits arcs
//   V  - Variant arcs
//   E  - InternaleS reSerences (treated identically to references in our model)
//   R  - References
//   P  - Payloads
//   S  - Specializes
//
// We implement this by walking each prim path and gathering an ordered list of
// `PrimContribution`s — strongest first — then resolving fields by picking the
// first opinion in that order, list-op fields composing across strength.

import type {
  AttributeSpec,
  LayerSpec,
  PrimSpec,
  PrimSpecifier,
  PropertySpec,
  RelationshipSpec,
  UsdLayerOffset,
  UsdListOp,
  UsdReference,
  UsdValue,
  VariantSetSpec,
} from '../model';
import { parseUsdPath, usdPathToString } from '../model';
import { reduceListOps } from './ListOps';
import { resolveAssetUri } from '../resolver';
import { type LoadLayerOptions } from '../loadLayer';
import { AssetResolver } from '../resolver';
import { assembleLayerStack, type LayerStack, type LoadedLayer } from './LayerStack';

export type PayloadPolicy = 'loadAll' | 'loadNone' | ((primPath: string) => boolean);

export type ComposeOptions = LoadLayerOptions & {
  resolver?: AssetResolver;
  /** Initial variant selections applied at composition time (override authored). */
  variantSelections?: Record<string, string>;
  /** When/which payloads to load. Default `'loadAll'`. */
  payloadPolicy?: PayloadPolicy;
  /** Only include prims with these purposes. Default = `['default','render']`. */
  purposes?: ReadonlyArray<'default' | 'render' | 'proxy' | 'guide'>;
};

/**
 * One opinion source contributing to a prim. Stronger sources appear earlier
 * in the array.
 */
export type PrimOpinion = {
  /** Loaded layer that owns this opinion. */
  readonly layer: LoadedLayer;
  /** The prim spec inside `layer`. */
  readonly spec: PrimSpec;
  /** Composed time offset from root layer to this opinion's local layer. */
  readonly offset: UsdLayerOffset;
};

export type ComposedPrim = {
  /** Absolute scene path. */
  readonly path: string;
  readonly name: string;
  readonly typeName: string;
  readonly specifier: PrimSpecifier;
  readonly active: boolean;
  readonly purpose: 'default' | 'render' | 'proxy' | 'guide';
  readonly visibility: 'inherited' | 'invisible';
  readonly kind: string | undefined;
  readonly properties: ReadonlyMap<string, ComposedProperty>;
  readonly children: ReadonlyArray<ComposedPrim>;
  readonly opinions: ReadonlyArray<PrimOpinion>;
  readonly variantSets: ReadonlyMap<string, VariantSetSpec>;
  readonly variantSelection: ReadonlyMap<string, string>;
};

export type ComposedProperty = {
  readonly name: string;
  readonly kind: 'attribute' | 'relationship';
  readonly typeName?: AttributeSpec['typeName'];
  readonly variability?: 'varying' | 'uniform';
  readonly defaultValue?: UsdValue;
  readonly timeSamples?: ReadonlyArray<{ time: number; value: UsdValue }>;
  readonly connections?: ReadonlyArray<string>;
  readonly targets?: ReadonlyArray<string>;
  /** Strength-ordered list of (layer, attribute or relationship spec) tuples. */
  readonly opinions: ReadonlyArray<{
    layer: LoadedLayer;
    spec: PropertySpec;
    offset: UsdLayerOffset;
  }>;
};

const DEFAULT_PURPOSES = ['default', 'render'] as const;

const composeOffset = (a: UsdLayerOffset, b: UsdLayerOffset): UsdLayerOffset => ({
  offset: a.scale * b.offset + a.offset,
  scale: a.scale * b.scale,
});

/**
 * Build the fully-composed prim tree starting from a root layer URI.
 */
export const composeStage = async (
  rootUri: string,
  options: ComposeOptions = {},
): Promise<{ root: ComposedPrim; defaultPrim?: string; layerStack: LayerStack }> => {
  const resolver = options.resolver ?? new AssetResolver(options);
  const purposes = new Set(options.purposes ?? DEFAULT_PURPOSES);
  const variantOverrides = new Map(Object.entries(options.variantSelections ?? {}));
  const payloadPolicy: PayloadPolicy = options.payloadPolicy ?? 'loadAll';
  const wantPayload = (path: string): boolean => {
    if (payloadPolicy === 'loadAll') return true;
    if (payloadPolicy === 'loadNone') return false;
    return payloadPolicy(path);
  };

  const layerStack = await assembleLayerStack(rootUri, { resolver });

  // Cache for lazily-loaded reference/payload layer stacks keyed by absolute URI.
  const externalStackCache = new Map<string, Promise<LayerStack>>();
  const loadExternalStack = (uri: string): Promise<LayerStack> => {
    let p = externalStackCache.get(uri);
    if (!p) {
      p = assembleLayerStack(uri, { resolver });
      externalStackCache.set(uri, p);
    }
    return p;
  };

  // Cycle protection: track active arc targets in the recursion path.
  const arcStack: string[] = [];

  const composePrimAtPath = async (
    path: string,
    contributions: ReadonlyArray<PrimOpinion>,
  ): Promise<ComposedPrim | null> => {
    if (contributions.length === 0) return null;

    // Active flag: any 'active=false' opinion (per LIVERPS strongest wins).
    let active = true;
    for (const op of contributions) {
      if (op.spec.active === false) { active = false; break; }
      if (op.spec.active === true) break;
    }
    if (!active) return null;

    // typeName / specifier / kind: strongest opinion wins.
    let typeName = '';
    let specifier: PrimSpecifier = 'over';
    let kind: string | undefined;
    let purpose: ComposedPrim['purpose'] = 'default';
    let visibility: ComposedPrim['visibility'] = 'inherited';
    for (const op of contributions) {
      if (typeName === '' && op.spec.typeName) typeName = op.spec.typeName;
      if (specifier === 'over' && op.spec.specifier !== 'over') specifier = op.spec.specifier;
      if (kind === undefined && op.spec.kind) kind = op.spec.kind;
      if (op.spec.purpose && (op.spec.purpose === 'default' || op.spec.purpose === 'render' || op.spec.purpose === 'proxy' || op.spec.purpose === 'guide')) {
        purpose = op.spec.purpose;
        break;
      }
    }
    // Visibility: search 'visibility' metadata + 'visibility' attribute opinion.
    for (const op of contributions) {
      const v = op.spec.metadata?.visibility;
      if (v && v.type === 'token' && v.value === 'invisible') { visibility = 'invisible'; break; }
    }

    if (!purposes.has(purpose)) return null;

    // Variant selection: composed from authored selection + caller overrides.
    const variantSelection = new Map<string, string>();
    for (const op of contributions.slice().reverse()) {
      if (op.spec.variantSelection) {
        for (const [k, v] of Object.entries(op.spec.variantSelection)) variantSelection.set(k, v);
      }
    }
    // Caller overrides win.
    for (const [k, v] of variantOverrides) {
      if (k.startsWith(path + '{')) {
        const setName = k.slice(path.length + 1, k.length - 1);
        variantSelection.set(setName, v);
      } else if (k === path) {
        // Format "primPath" with single { selection: name } not used; skip.
      }
    }

    // Variant sets union from all opinions (strongest first wins typeName collisions, but we just merge by name).
    const variantSets = new Map<string, VariantSetSpec>();
    for (const op of contributions.slice().reverse()) {
      for (const vs of op.spec.variantSets) variantSets.set(vs.name, vs);
    }

    // Compose composition arcs (references / payloads / inherits / specializes).
    const refLists: Array<UsdListOp<UsdReference> | undefined> = [];
    const payloadLists: Array<UsdListOp<UsdReference> | undefined> = [];
    const inheritLists: Array<UsdListOp<string> | undefined> = [];
    const specializeLists: Array<UsdListOp<string> | undefined> = [];
    // Iterate weakest-first for list-op composition.
    for (const op of contributions.slice().reverse()) {
      refLists.push(op.spec.references);
      payloadLists.push(op.spec.payloads);
      inheritLists.push(op.spec.inherits);
      specializeLists.push(op.spec.specializes);
    }
    const refs = reduceListOps(refLists, (a, b) => a.assetPath === b.assetPath && a.primPath === b.primPath);
    const payloads = reduceListOps(payloadLists, (a, b) => a.assetPath === b.assetPath && a.primPath === b.primPath);
    const inherits = reduceListOps(inheritLists);
    const specializes = reduceListOps(specializeLists);

    // Build the augmented contribution list following LIVERPS:
    //   L (local) + I (inherits) + V (variants) + R (references) + P (payloads) + S (specializes)
    const augmented: PrimOpinion[] = [...contributions];

    // Inherits: pull opinions from sibling prim paths in the same stage.
    for (const inh of inherits) {
      const arcKey = `inherit:${path}:${inh}`;
      if (arcStack.includes(arcKey)) continue;
      arcStack.push(arcKey);
      try {
        const inherited = collectLocalOpinions(layerStack, inh);
        augmented.push(...inherited);
      } finally {
        arcStack.pop();
      }
    }

    // Variants: when a selection exists, fold the variant's prim opinions in.
    for (const [setName, variantName] of variantSelection) {
      const set = variantSets.get(setName);
      if (!set) continue;
      const variant = set.variants.find((v) => v.name === variantName);
      if (!variant) continue;
      // Variant prims are owned by the same layer stack; treat them as local
      // opinions sharing the same layer/offset as the strongest variant-set
      // declarer. Find that contributor.
      const declarer = contributions.find((op) => op.spec.variantSets.some((vs) => vs.name === setName)) ?? contributions[0]!;
      augmented.push({ layer: declarer.layer, spec: variant.prim, offset: declarer.offset });
    }

    // References.
    for (const ref of refs) {
      const arcKey = `ref:${ref.assetPath}:${ref.primPath ?? ''}`;
      if (arcStack.includes(arcKey)) continue;
      arcStack.push(arcKey);
      try {
        augmented.push(...await collectExternalOpinions(ref, contributions[0]!.layer));
      } finally {
        arcStack.pop();
      }
    }

    // Payloads.
    if (wantPayload(path)) {
      for (const pl of payloads) {
        const arcKey = `payload:${pl.assetPath}:${pl.primPath ?? ''}`;
        if (arcStack.includes(arcKey)) continue;
        arcStack.push(arcKey);
        try {
          augmented.push(...await collectExternalOpinions(pl, contributions[0]!.layer));
        } finally {
          arcStack.pop();
        }
      }
    }

    // Specializes (weakest of all arcs).
    for (const sp of specializes) {
      const arcKey = `spec:${path}:${sp}`;
      if (arcStack.includes(arcKey)) continue;
      arcStack.push(arcKey);
      try {
        const inherited = collectLocalOpinions(layerStack, sp);
        augmented.push(...inherited);
      } finally {
        arcStack.pop();
      }
    }

    // Properties: merge all opinions across all augmented contributors.
    const propertyOpinions = new Map<string, Array<{ layer: LoadedLayer; spec: PropertySpec; offset: UsdLayerOffset }>>();
    for (const op of augmented) {
      for (const prop of op.spec.properties) {
        const arr = propertyOpinions.get(prop.name) ?? [];
        arr.push({ layer: op.layer, spec: prop, offset: op.offset });
        propertyOpinions.set(prop.name, arr);
      }
    }
    const properties = new Map<string, ComposedProperty>();
    for (const [name, opinions] of propertyOpinions) {
      properties.set(name, composeProperty(name, opinions));
    }

    // Children: take the union of child names across all opinions, then
    // recurse on each. Strongest opinion wins for typeName/specifier/etc.
    const childOrder: string[] = [];
    const childOpinions = new Map<string, PrimOpinion[]>();
    for (const op of augmented) {
      for (const child of op.spec.children) {
        if (!childOpinions.has(child.name)) childOrder.push(child.name);
        const arr = childOpinions.get(child.name) ?? [];
        arr.push({ layer: op.layer, spec: child, offset: op.offset });
        childOpinions.set(child.name, arr);
      }
    }
    const children: ComposedPrim[] = [];
    for (const name of childOrder) {
      const childPath = path === '/' ? `/${name}` : `${path}/${name}`;
      const composed = await composePrimAtPath(childPath, childOpinions.get(name)!);
      if (composed) children.push(composed);
    }

    return {
      path,
      name: contributions[0]!.spec.name,
      typeName,
      specifier,
      active,
      purpose,
      visibility,
      kind,
      properties,
      children,
      opinions: contributions,
      variantSets,
      variantSelection,
    };
  };

  const collectLocalOpinions = (
    stack: LayerStack,
    primPath: string,
  ): PrimOpinion[] => {
    const out: PrimOpinion[] = [];
    const segs = parseUsdPath(primPath).segments.map((s: { name: string }) => s.name);
    for (const loaded of stack.layers) {
      const spec = findPrimByPath(loaded.layer, segs);
      if (spec) out.push({ layer: loaded, spec, offset: loaded.offset });
    }
    return out;
  };

  const collectExternalOpinions = async (
    arc: UsdReference,
    anchorLayer: LoadedLayer,
  ): Promise<PrimOpinion[]> => {
    const anchorIdentifier = anchorLayer.layer.identifier;
    const resolved = arc.assetPath ? resolveAssetUri(anchorIdentifier, arc.assetPath) : anchorIdentifier;
    let externalStack: LayerStack;
    if (arc.assetPath && resolved !== anchorIdentifier) {
      externalStack = await loadExternalStack(resolved);
    } else {
      externalStack = layerStack;
    }
    // Determine the source prim path: explicit `primPath` or the layer's `defaultPrim`.
    let sourcePath = arc.primPath;
    if (!sourcePath) {
      const dp = externalStack.layers[0]?.layer.defaultPrim;
      if (!dp) return [];
      sourcePath = `/${dp}`;
    }
    const composed = collectLocalOpinions(externalStack, sourcePath);
    if (arc.layerOffset) {
      // Apply the arc's local offset on top of each contributor's offset.
      return composed.map((op) => ({ ...op, offset: composeOffset(op.offset, arc.layerOffset!) }));
    }
    return composed;
  };

  // Bootstrap: gather opinions on each root prim across the full layer stack.
  const rootContribs = new Map<string, PrimOpinion[]>();
  const rootOrder: string[] = [];
  for (const loaded of layerStack.layers) {
    for (const prim of loaded.layer.rootPrims) {
      if (!rootContribs.has(prim.name)) rootOrder.push(prim.name);
      const arr = rootContribs.get(prim.name) ?? [];
      arr.push({ layer: loaded, spec: prim, offset: loaded.offset });
      rootContribs.set(prim.name, arr);
    }
  }

  const rootChildren: ComposedPrim[] = [];
  for (const name of rootOrder) {
    const composed = await composePrimAtPath(`/${name}`, rootContribs.get(name)!);
    if (composed) rootChildren.push(composed);
  }
  // Synthesize a pseudo-root prim.
  const root: ComposedPrim = {
    path: '/',
    name: '',
    typeName: '',
    specifier: 'def',
    active: true,
    purpose: 'default',
    visibility: 'inherited',
    kind: undefined,
    properties: new Map(),
    children: rootChildren,
    opinions: [],
    variantSets: new Map(),
    variantSelection: new Map(),
  };

  return {
    root,
    defaultPrim: layerStack.layers[0]?.layer.defaultPrim,
    layerStack,
  };
};

const findPrimByPath = (layer: LayerSpec, segments: ReadonlyArray<string>): PrimSpec | undefined => {
  if (segments.length === 0) return undefined;
  let current: PrimSpec | undefined = layer.rootPrims.find((p) => p.name === segments[0]);
  for (let i = 1; i < segments.length && current; i += 1) {
    const next: PrimSpec | undefined = current.children.find((c) => c.name === segments[i]);
    current = next;
  }
  return current;
};

const composeProperty = (
  name: string,
  opinions: ReadonlyArray<{ layer: LoadedLayer; spec: PropertySpec; offset: UsdLayerOffset }>,
): ComposedProperty => {
  const isRel = opinions[0]!.spec.kind === 'relationship';
  if (isRel) {
    const relOps: Array<UsdListOp<string> | undefined> = [];
    for (const op of opinions.slice().reverse()) {
      relOps.push((op.spec as RelationshipSpec).targets);
    }
    const targets = reduceListOps(relOps);
    return {
      name,
      kind: 'relationship',
      targets,
      opinions,
    };
  }
  // Attribute composition: typeName/variability strongest wins; default value
  // strongest non-undefined wins; timeSamples — strongest non-empty wins (USD
  // does not merge timeSample maps across opinions, only per-attribute).
  let typeName: AttributeSpec['typeName'] | undefined;
  let variability: 'varying' | 'uniform' | undefined;
  let defaultValue: UsdValue | undefined;
  let timeSamples: ReadonlyArray<{ time: number; value: UsdValue }> | undefined;
  let connectionLists: Array<UsdListOp<string> | undefined> = [];
  for (const op of opinions) {
    const a = op.spec as AttributeSpec;
    if (typeName === undefined && a.typeName) typeName = a.typeName;
    if (variability === undefined && a.variability) variability = a.variability;
    if (defaultValue === undefined && a.defaultValue !== undefined) defaultValue = a.defaultValue;
    if (timeSamples === undefined && a.timeSamples && a.timeSamples.length > 0) {
      // Apply the contributor's offset to each sample time.
      const off = op.offset;
      timeSamples = a.timeSamples.map((s) => ({
        time: off.scale * s.time + off.offset,
        value: s.value,
      }));
    }
  }
  // Connections list-op (weakest first).
  for (const op of opinions.slice().reverse()) {
    connectionLists.push((op.spec as AttributeSpec).connections);
  }
  const connections = reduceListOps(connectionLists);

  return {
    name,
    kind: 'attribute',
    typeName,
    variability,
    defaultValue,
    timeSamples,
    connections,
    opinions,
  };
};

/** Convenience: serialise a composed prim path back to a string. */
export const composedPrimPath = (prim: ComposedPrim): string => prim.path;

/** Re-export for callers that want to traverse via `parseUsdPath`. */
export { usdPathToString };
