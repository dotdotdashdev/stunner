// Asset resolver — abstracts the source of layer/asset bytes so the USD loader
// can transparently fetch from URLs, blobs, or USDZ packages.
//
// The resolver operates on opaque "asset URIs" composed of:
//   - A base URI (e.g. a `https://...` URL or a workspace-relative path).
//   - Optional bracketed package-internal sub-paths
//     (`outer.usdz[inner/foo.png]`, possibly nested).
//
// Resolution order:
//   1. If the URI contains `[...]`, find the outermost USDZ, fetch it once,
//      cache the package, then recursively resolve the inner.
//   2. Otherwise, fetch the bytes via the configured loader (usually `fetch`).

import {
  parsePackageUri,
  readUsdzPackage,
  type UsdzPackage,
} from '../usdz';

export type AssetBytes = Readonly<{
  uri: string;
  bytes: Uint8Array;
}>;

export type AssetFetcher = (uri: string) => Promise<Uint8Array>;

/** Resolve a relative URI against a base, mirroring USD's anchor semantics
 * (spec \u00a78.5). Package bracket suffixes are preserved across the join.
 */
export const resolveAssetUri = (anchor: string, ref: string): string => {
  if (!ref) return anchor;
  if (/^[a-z][a-z0-9+.\-]*:/i.test(ref)) return ref; // already absolute (URL scheme)
  if (ref.startsWith('/')) return ref;
  // Strip package suffix from anchor for joining.
  const { outer: anchorOuter, inner: anchorInner } = parsePackageUri(anchor);
  // If the anchor is *inside* a package and the reference is relative, the
  // reference resolves inside that same package.
  if (anchorInner !== undefined) {
    const innerJoined = joinRelative(stripFilename(anchorInner), ref);
    return `${anchorOuter}[${innerJoined}]`;
  }
  return joinRelative(stripFilename(anchorOuter), ref);
};

const stripFilename = (path: string): string => {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
};

const joinRelative = (basePrefix: string, ref: string): string => {
  // Resolve `..` and `.` segments in `ref` against `basePrefix`.
  const baseSegs = basePrefix === '' ? [] : basePrefix.split('/').filter((s) => s !== '');
  const refSegs = ref.split('/');
  for (const seg of refSegs) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { baseSegs.pop(); continue; }
    baseSegs.push(seg);
  }
  return baseSegs.join('/');
};

// -- Resolver implementation --------------------------------------------------

export type AssetResolverOptions = {
  /** Custom byte fetcher; defaults to `globalThis.fetch`. */
  fetcher?: AssetFetcher;
};

export class AssetResolver {
  private readonly fetcher: AssetFetcher;
  private readonly packageCache = new Map<string, Promise<UsdzPackage>>();

  constructor(opts: AssetResolverOptions = {}) {
    this.fetcher = opts.fetcher ?? defaultFetcher;
  }

  /**
   * Read the bytes of an asset, transparently traversing nested USDZ
   * packages.
   */
  async read(uri: string): Promise<AssetBytes> {
    const { outer, inner } = parsePackageUri(uri);
    if (inner === undefined) {
      const bytes = await this.fetcher(outer);
      return { uri, bytes };
    }
    const pkg = await this.loadPackage(outer);
    return this.readFromPackage(pkg, outer, inner);
  }

  private async readFromPackage(
    pkg: UsdzPackage,
    pkgUri: string,
    inner: string,
  ): Promise<AssetBytes> {
    // The inner path may itself be a package URI for nested packages.
    const { outer: innerEntryPath, inner: deeperInner } = parsePackageUri(inner);
    const bytes = pkg.get(innerEntryPath);
    if (!bytes) {
      throw new Error(`USDZ package ${pkgUri} has no entry "${innerEntryPath}"`);
    }
    if (deeperInner === undefined) {
      return { uri: `${pkgUri}[${inner}]`, bytes };
    }
    // Nested package: parse the inner USDZ and recurse. Cache by full path.
    const nestedKey = `${pkgUri}[${innerEntryPath}]`;
    let nestedPromise = this.packageCache.get(nestedKey);
    if (!nestedPromise) {
      nestedPromise = Promise.resolve(readUsdzPackage(bytes));
      this.packageCache.set(nestedKey, nestedPromise);
    }
    const nested = await nestedPromise;
    return this.readFromPackage(nested, nestedKey, deeperInner);
  }

  private loadPackage(uri: string): Promise<UsdzPackage> {
    let p = this.packageCache.get(uri);
    if (!p) {
      p = this.fetcher(uri).then((bytes) => readUsdzPackage(bytes));
      this.packageCache.set(uri, p);
    }
    return p;
  }
}

const defaultFetcher: AssetFetcher = async (uri) => {
  const res = await fetch(uri);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${uri}`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
};
