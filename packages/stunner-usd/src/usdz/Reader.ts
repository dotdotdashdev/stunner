// USDZ reader — see spec §16.4 ("Package").
//
// USDZ is an uncompressed ZIP archive ("STORED" only, file data aligned to
// 64 bytes) packaging USDA/USDC layers and their referenced asset files. The
// *default layer* is the first file recorded in the archive's central
// directory. Sub-files are referenced by the outer USDZ's path with bracketed
// inner-paths, e.g. `world.usdz[textures/albedo.png]`. Nested packages are
// allowed and addressed recursively (`outer.usdz[mid.usdz[inner.png]]`).
//
// We use `fflate` purely as a zip parser; USDZ's STORED-only requirement
// means decompression is a no-op (entries return raw bytes).

import { unzipSync } from 'fflate';

export class UsdzError extends Error {}

export type UsdzEntry = {
  /** Path within the package (forward slashes). */
  readonly path: string;
  readonly bytes: Uint8Array;
};

export type UsdzPackage = {
  /** Ordered list of entries, in central-directory order. */
  readonly entries: ReadonlyArray<UsdzEntry>;
  /** Lookup by path. */
  get(path: string): Uint8Array | undefined;
  /** The first entry; treated as the default layer per spec \u00a716.4.4. */
  readonly defaultLayer: UsdzEntry;
};

const LAYER_EXTS = new Set(['usd', 'usda', 'usdc', 'usdz']);

const extOf = (path: string): string => {
  const i = path.lastIndexOf('.');
  return i < 0 ? '' : path.slice(i + 1).toLowerCase();
};

export const readUsdzPackage = (buffer: ArrayBuffer | Uint8Array): UsdzPackage => {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(u8);
  } catch (err) {
    throw new UsdzError(`failed to read USDZ: ${(err as Error).message}`);
  }
  const entries: UsdzEntry[] = [];
  for (const [path, bytes] of Object.entries(unzipped)) {
    entries.push({ path, bytes });
  }
  if (entries.length === 0) {
    throw new UsdzError('USDZ archive contains no entries');
  }
  // Default layer is the first entry whose extension is a layer format. Spec
  // says the *first* file is the default; in practice authors honour this but
  // we still verify it's a layer file. If not, fall back to first layer.
  let defaultLayer = entries[0]!;
  if (!LAYER_EXTS.has(extOf(defaultLayer.path))) {
    const first = entries.find((e) => LAYER_EXTS.has(extOf(e.path)));
    if (!first) throw new UsdzError('USDZ archive contains no USD layer file');
    defaultLayer = first;
  }
  const map = new Map<string, Uint8Array>();
  for (const e of entries) map.set(e.path, e.bytes);
  return {
    entries,
    get: (p) => map.get(p),
    defaultLayer,
  };
};

/**
 * Parse a USDZ-aware asset URI of the form `outer/path.usdz[inner/file.png]`,
 * returning the outer path and the inner sub-path (or `undefined` if not a
 * package URI). The inner sub-path may itself be a package URI for nested
 * packages.
 */
export const parsePackageUri = (uri: string): { outer: string; inner: string | undefined } => {
  const open = uri.indexOf('[');
  if (open < 0 || !uri.endsWith(']')) return { outer: uri, inner: undefined };
  const outer = uri.slice(0, open);
  const inner = uri.slice(open + 1, uri.length - 1);
  return { outer, inner };
};

/**
 * Build a USDZ-aware URI from an outer path and inner sub-path:
 *   joinPackageUri('a/b.usdz', 'tex/c.png') → 'a/b.usdz[tex/c.png]'
 */
export const joinPackageUri = (outer: string, inner: string): string =>
  `${outer}[${inner}]`;
