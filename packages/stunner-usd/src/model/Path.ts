// USD path grammar — see USD Core Spec §8.
//
// We support absolute prim paths (`/Foo/Bar`), relative prim paths (`Foo/Bar`,
// `../Foo`), property paths (`/Foo.attr`, `/Foo.ns:attr`), and variant
// selectors embedded in prim paths (`/Foo{set=variant}Child`). Paths are
// represented as immutable structures plus a canonical string form.
//
// We deliberately do not perform Unicode normalisation; per the spec, paths
// are byte/codepoint equivalent only.

export type PrimPathSegment = {
  readonly name: string;
  /**
   * Variant selectors that immediately precede this segment, ordered from
   * outermost to innermost. An empty array (the common case) is represented as
   * undefined to keep memory low.
   */
  readonly variantSelections?: ReadonlyArray<{
    readonly setName: string;
    readonly variantName: string;
  }>;
};

export type UsdPath = {
  readonly kind: 'prim' | 'property';
  /** True when the path begins at the pseudo-root '/'. */
  readonly absolute: boolean;
  /** Number of leading '..' segments for relative paths. */
  readonly parentHops: number;
  /** Prim segments from root (or anchor) to leaf. */
  readonly segments: ReadonlyArray<PrimPathSegment>;
  /** Property name (with optional namespace prefixes joined by ':'). */
  readonly property?: string;
};

const IDENT_START_RE = /[A-Za-z_]/;
const IDENT_CONT_RE = /[A-Za-z0-9_]/;

const isIdentStart = (ch: string): boolean => IDENT_START_RE.test(ch);
const isIdentCont = (ch: string): boolean => IDENT_CONT_RE.test(ch);

/**
 * Parse a USD path string. Throws on invalid input.
 *
 * Grammar (subset, ASCII; see spec §8.5 for the Unicode-aware grammar):
 *   path        := absPath | relPath
 *   absPath     := '/' (primSeg ('/' primSeg)*)? ('.' propName)?
 *   relPath     := ('..' '/')* primSeg ('/' primSeg)* ('.' propName)?
 *               |  '.' propName
 *   primSeg     := variantBlock* ident
 *   variantBlock:= '{' ident '=' ident '}'
 *   propName    := ident (':' ident)*
 */
export const parseUsdPath = (input: string): UsdPath => {
  if (input.length === 0) {
    throw new Error('parseUsdPath: empty path is not valid');
  }
  let i = 0;

  const peek = (): string => input[i] ?? '';

  const expect = (ch: string): void => {
    if (input[i] !== ch) {
      throw new Error(
        `parseUsdPath: expected '${ch}' at position ${i} of '${input}'`,
      );
    }
    i += 1;
  };

  const readIdent = (): string => {
    const start = i;
    if (!isIdentStart(peek())) {
      throw new Error(
        `parseUsdPath: expected identifier at position ${i} of '${input}'`,
      );
    }
    i += 1;
    while (i < input.length && isIdentCont(input[i]!)) {
      i += 1;
    }
    return input.slice(start, i);
  };

  let absolute = false;
  let parentHops = 0;

  if (peek() === '/') {
    absolute = true;
    i += 1;
    if (i === input.length) {
      return {
        kind: 'prim',
        absolute: true,
        parentHops: 0,
        segments: [],
      };
    }
  } else {
    while (input.startsWith('..', i)) {
      parentHops += 1;
      i += 2;
      if (peek() === '/') {
        i += 1;
      } else {
        break;
      }
    }
  }

  // Property-only relative path: '.attr' (must have no parent hops and not absolute)
  if (!absolute && parentHops === 0 && peek() === '.') {
    i += 1;
    const property = readNamespacedName();
    if (i !== input.length) {
      throw new Error(
        `parseUsdPath: trailing characters after property in '${input}'`,
      );
    }
    return {
      kind: 'property',
      absolute: false,
      parentHops: 0,
      segments: [],
      property,
    };
  }

  const segments: PrimPathSegment[] = [];
  let property: string | undefined;

  while (i < input.length) {
    // Variant selector(s) that prefix this segment.
    const variantSelections: Array<{ setName: string; variantName: string }> = [];
    while (peek() === '{') {
      i += 1;
      const setName = readIdent();
      expect('=');
      const variantName = readIdent();
      expect('}');
      variantSelections.push({ setName, variantName });
    }
    if (!isIdentStart(peek())) {
      if (variantSelections.length > 0) {
        throw new Error(
          `parseUsdPath: variant selector must be followed by a prim name in '${input}'`,
        );
      }
      break;
    }
    const name = readIdent();
    segments.push(
      variantSelections.length === 0
        ? { name }
        : { name, variantSelections },
    );

    if (peek() === '/') {
      i += 1;
      continue;
    }
    if (peek() === '.') {
      i += 1;
      property = readNamespacedName();
      break;
    }
    break;
  }

  if (i !== input.length) {
    throw new Error(
      `parseUsdPath: unexpected character at position ${i} of '${input}'`,
    );
  }

  return {
    kind: property === undefined ? 'prim' : 'property',
    absolute,
    parentHops,
    segments,
    property,
  };

  // -- Helpers in closure ----------------------------------------------------

  function readNamespacedName(): string {
    const parts: string[] = [readIdent()];
    while (peek() === ':') {
      i += 1;
      parts.push(readIdent());
    }
    return parts.join(':');
  }
};

export const usdPathToString = (path: UsdPath): string => {
  let out = '';
  if (path.absolute) {
    out += '/';
  } else {
    for (let h = 0; h < path.parentHops; h += 1) {
      out += '../';
    }
  }
  const segs = path.segments;
  for (let s = 0; s < segs.length; s += 1) {
    const seg = segs[s]!;
    if (seg.variantSelections) {
      for (const v of seg.variantSelections) {
        out += `{${v.setName}=${v.variantName}}`;
      }
    }
    out += seg.name;
    if (s < segs.length - 1) {
      out += '/';
    }
  }
  if (path.property !== undefined) {
    if (path.absolute && path.segments.length === 0) {
      // '.' on the pseudo-root would re-anchor; not a valid composed path.
      out += '.';
    } else if (!path.absolute && path.parentHops === 0 && segs.length === 0) {
      out += '.';
    } else {
      out += '.';
    }
    out += path.property;
  }
  return out;
};

/** Strip variant selectors and property segment, returning the bare prim path. */
export const stripVariantSelections = (path: UsdPath): UsdPath => ({
  kind: 'prim',
  absolute: path.absolute,
  parentHops: path.parentHops,
  segments: path.segments.map((s) => ({ name: s.name })),
});

/** Append a prim child name to an existing prim path. */
export const appendChild = (path: UsdPath, name: string): UsdPath => {
  if (path.kind !== 'prim') {
    throw new Error('appendChild: cannot append to a property path');
  }
  return {
    kind: 'prim',
    absolute: path.absolute,
    parentHops: path.parentHops,
    segments: [...path.segments, { name }],
  };
};

/** Resolve a relative path against an absolute anchor prim path. */
export const resolveAgainst = (anchor: UsdPath, rel: UsdPath): UsdPath => {
  if (rel.absolute) {
    return rel;
  }
  if (!anchor.absolute) {
    throw new Error('resolveAgainst: anchor must be absolute');
  }
  const base = anchor.kind === 'property'
    ? { ...anchor, kind: 'prim' as const, property: undefined }
    : anchor;
  if (rel.parentHops > base.segments.length) {
    throw new Error('resolveAgainst: parent hop escapes root');
  }
  const trimmed = base.segments.slice(0, base.segments.length - rel.parentHops);
  const segs = [...trimmed, ...rel.segments];
  return {
    kind: rel.kind,
    absolute: true,
    parentHops: 0,
    segments: segs,
    property: rel.property,
  };
};
