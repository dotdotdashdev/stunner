// LayerStack — recursively loads a root layer's `subLayers` and produces an
// ordered list of `LoadedLayer`s with composed `LayerOffset`s.
//
// LIVERPS strength order is determined by the caller (PrimIndex); this module
// is responsible only for materialising the *layer* stack of a single
// rooted file (the strongest opinions come from the root, weaker from each
// subLayer in declaration order — see USD spec §10.5).

import type { LayerSpec, UsdLayerOffset } from '../model';
import { IDENTITY_LAYER_OFFSET } from '../model';
import { loadLayer, type LoadLayerOptions } from '../loadLayer';
import { AssetResolver } from '../resolver';

export type LoadedLayer = {
  /** The parsed layer. */
  readonly layer: LayerSpec;
  /** Composed offset from the root layer to this layer's local time. */
  readonly offset: UsdLayerOffset;
  /** Stack of layer identifiers from root → this layer (for cycle detection). */
  readonly chain: ReadonlyArray<string>;
};

export type LayerStack = {
  /** Layers in strength order: root first, weakest last. */
  readonly layers: ReadonlyArray<LoadedLayer>;
  /** Lookup by layer identifier. */
  readonly byIdentifier: ReadonlyMap<string, LoadedLayer>;
};

const composeOffset = (a: UsdLayerOffset, b: UsdLayerOffset): UsdLayerOffset => ({
  // Convention from USD spec §10.4.2: composed time = a.scale * (b.scale * t + b.offset) + a.offset
  offset: a.scale * b.offset + a.offset,
  scale: a.scale * b.scale,
});

export type AssembleOptions = LoadLayerOptions & {
  resolver?: AssetResolver;
};

/**
 * Recursively load a root layer's subLayer tree and return the resulting
 * `LayerStack`. SubLayers are loaded depth-first; cycles abort with a thrown
 * error.
 */
export const assembleLayerStack = async (
  rootUri: string,
  options: AssembleOptions = {},
): Promise<LayerStack> => {
  const resolver = options.resolver ?? new AssetResolver(options);
  const layers: LoadedLayer[] = [];
  const byIdentifier = new Map<string, LoadedLayer>();

  const walk = async (
    uri: string,
    parentOffset: UsdLayerOffset,
    chain: string[],
  ): Promise<void> => {
    if (chain.includes(uri)) {
      throw new Error(`USD subLayer cycle detected: ${chain.join(' → ')} → ${uri}`);
    }
    const layer = await loadLayer(uri, { resolver });
    const composedChain = [...chain, uri];
    const loaded: LoadedLayer = {
      layer,
      offset: parentOffset,
      chain: composedChain,
    };
    layers.push(loaded);
    byIdentifier.set(uri, loaded);

    if (layer.subLayers) {
      for (const sub of layer.subLayers) {
        const subOffset = composeOffset(parentOffset, sub.layerOffset ?? IDENTITY_LAYER_OFFSET);
        await walk(sub.assetPath, subOffset, composedChain);
      }
    }
  };

  await walk(rootUri, IDENTITY_LAYER_OFFSET, []);
  return { layers, byIdentifier };
};
