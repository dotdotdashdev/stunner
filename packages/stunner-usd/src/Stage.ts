// Stage — top-level facade over a composed prim tree.
//
// Loaders create a `Stage` via `openStage(uri, options)`; downstream schema
// translators consume `getPrim(path)`, `traverse`, etc. This is the minimum
// surface needed by Phase D bridges; richer query APIs can land later.

import type { UsdValue } from './model';
import {
  composeStage,
  type ComposedPrim,
  type ComposedProperty,
  type ComposeOptions,
} from './compose/PrimIndex';
import { ValueResolver, type ValueResolverOptions } from './resolve/ValueResolver';
import type { LayerStack } from './compose/LayerStack';

export type StageOpenOptions = ComposeOptions & ValueResolverOptions;

export class Stage {
  private readonly resolver: ValueResolver;
  private readonly byPath: Map<string, ComposedPrim>;
  public readonly root: ComposedPrim;
  public readonly defaultPrimName: string | undefined;
  public readonly layerStack: LayerStack;

  constructor(
    root: ComposedPrim,
    defaultPrimName: string | undefined,
    layerStack: LayerStack,
    options: ValueResolverOptions = {},
  ) {
    this.root = root;
    this.defaultPrimName = defaultPrimName;
    this.layerStack = layerStack;
    this.resolver = new ValueResolver(options);
    this.byPath = new Map();
    this.indexPrim(root);
  }

  private indexPrim(prim: ComposedPrim): void {
    this.byPath.set(prim.path, prim);
    for (const c of prim.children) this.indexPrim(c);
  }

  getPrim(path: string): ComposedPrim | undefined {
    return this.byPath.get(path);
  }

  getDefaultPrim(): ComposedPrim | undefined {
    if (!this.defaultPrimName) return undefined;
    return this.getPrim(`/${this.defaultPrimName}`);
  }

  /** Walk every prim depth-first, optionally filtered by `predicate`. */
  *traverse(predicate?: (prim: ComposedPrim) => boolean): Generator<ComposedPrim> {
    const stack: ComposedPrim[] = [this.root];
    while (stack.length > 0) {
      const p = stack.pop()!;
      if (!predicate || predicate(p)) yield p;
      for (let i = p.children.length - 1; i >= 0; i -= 1) stack.push(p.children[i]!);
    }
  }

  getAttribute(primPath: string, attrName: string): ComposedProperty | undefined {
    const prim = this.getPrim(primPath);
    const prop = prim?.properties.get(attrName);
    return prop?.kind === 'attribute' ? prop : undefined;
  }

  getRelationshipTargets(primPath: string, relName: string): ReadonlyArray<string> | undefined {
    const prim = this.getPrim(primPath);
    const prop = prim?.properties.get(relName);
    return prop?.kind === 'relationship' ? prop.targets : undefined;
  }

  /** Resolve an attribute's value at the given time (undefined = default). */
  resolveAttribute(primPath: string, attrName: string, time?: number): UsdValue | undefined {
    const a = this.getAttribute(primPath, attrName);
    if (!a) return undefined;
    return this.resolver.resolve(a, time);
  }

  getTimeRange(): { start?: number; end?: number; tcps?: number; fps?: number } {
    const root = this.layerStack.layers[0]?.layer;
    return {
      start: root?.startTimeCode,
      end: root?.endTimeCode,
      tcps: root?.timeCodesPerSecond,
      fps: root?.framesPerSecond,
    };
  }
}

export const openStage = async (
  rootUri: string,
  options: StageOpenOptions = {},
): Promise<Stage> => {
  const composed = await composeStage(rootUri, options);
  return new Stage(composed.root, composed.defaultPrim, composed.layerStack, options);
};
