// Top-level layer loader. Reads a USD/USDA/USDC/USDZ asset by URI through an
// `AssetResolver` and returns a `LayerSpec`. For USDZ, the package's *default
// layer* is parsed (spec \u00a716.4.4).

import type { LayerSpec } from './model';
import { parseUsda } from './usda';
import { cratFileToLayerSpec, parseUsdcCrate } from './usdc';
import { AssetResolver, type AssetResolverOptions } from './resolver';
import { joinPackageUri, readUsdzPackage } from './usdz';

export type LoadLayerOptions = AssetResolverOptions & {
  /** Reuse an existing resolver. When set, `fetcher` is ignored. */
  resolver?: AssetResolver;
};

const USDC_MAGIC = [0x50, 0x58, 0x52, 0x2D, 0x55, 0x53, 0x44, 0x43]; // "PXR-USDC"
const ZIP_MAGIC = [0x50, 0x4B, 0x03, 0x04];                          // "PK\x03\x04"

const startsWith = (bytes: Uint8Array, sig: number[]): boolean => {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) if (bytes[i] !== sig[i]) return false;
  return true;
};

const sniffFormat = (uri: string, bytes: Uint8Array): 'usda' | 'usdc' | 'usdz' => {
  if (startsWith(bytes, USDC_MAGIC)) return 'usdc';
  if (startsWith(bytes, ZIP_MAGIC)) return 'usdz';
  // Fall back to extension hints; default to USDA.
  const lower = uri.toLowerCase();
  if (lower.endsWith('.usdc')) return 'usdc';
  if (lower.endsWith('.usdz')) return 'usdz';
  return 'usda';
};

export const loadLayer = async (
  uri: string,
  options: LoadLayerOptions = {},
): Promise<LayerSpec> => {
  const resolver = options.resolver ?? new AssetResolver(options);
  const asset = await resolver.read(uri);
  return parseLayerBytes(asset.uri, asset.bytes);
};

export const parseLayerBytes = (uri: string, bytes: Uint8Array): LayerSpec => {
  const format = sniffFormat(uri, bytes);
  if (format === 'usdc') {
    const crate = parseUsdcCrate(bytes);
    return cratFileToLayerSpec(crate, uri);
  }
  if (format === 'usdz') {
    const pkg = readUsdzPackage(bytes);
    const layer = pkg.defaultLayer;
    const innerUri = joinPackageUri(uri, layer.path);
    return parseLayerBytes(innerUri, layer.bytes);
  }
  // USDA: text format.
  const text = new TextDecoder('utf-8').decode(bytes);
  return parseUsda(text, { identifier: uri });
};
