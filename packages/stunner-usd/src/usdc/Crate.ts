// USDC structural parser — see spec §16.3.
//
// Reads the bootstrap, TOC, and the six standard sections (TOKENS, STRINGS,
// FIELDS, FIELDSETS, PATHS, SPECS) into in-memory tables. The resulting
// `CrateFile` exposes raw section data alongside the parsed tables so the
// value-decoding pass can resolve ValueReps lazily.

import { BinaryReader, decodeUtf8 } from './BinaryReader';
import { usdcLz4Decompress } from './Lz4';
import { decodeCompressedIntArray } from './CompressedInts';
import { decodeValueRep, type ValueRep } from './ValueRep';

export class UsdcParseError extends Error {}

// -- Header / bootstrap -------------------------------------------------------

const MAGIC = new Uint8Array([0x50, 0x58, 0x52, 0x2D, 0x55, 0x53, 0x44, 0x43]); // "PXR-USDC"

export type CrateVersion = { major: number; minor: number; patch: number };

const versionGte = (v: CrateVersion, m: number, n: number): boolean =>
  v.major > 0 || (v.major === 0 && (v.minor > m || (v.minor === m && v.patch >= n)));

// -- Spec tables --------------------------------------------------------------

export type CrateField = {
  /** Index into the tokens table. */
  readonly tokenIndex: number;
  readonly valueRep: ValueRep;
};

export type CrateSpec = {
  readonly pathIndex: number;
  /** Index into the fieldSets flat array (start of one group). */
  readonly fieldSetStart: number;
  /** Spec form id (see §16.3.8.4.6 table). */
  readonly form: number;
};

export type CratePathEntry = {
  /** Reconstructed full path string, e.g. '/Foo/Bar' or '/Foo.attr'. */
  readonly path: string;
  /** Parent path index (or -1 for root). */
  readonly parent: number;
  /** True when this entry is a property (came from a negative element token index). */
  readonly isProperty: boolean;
  /** The element token (just the local name segment). */
  readonly element: string;
};

export type CrateFile = {
  readonly version: CrateVersion;
  readonly tokens: ReadonlyArray<string>;
  readonly strings: ReadonlyArray<string>;
  readonly fields: ReadonlyArray<CrateField>;
  /**
   * Flat field-set array; groups end at the index immediately before the next
   * sentinel value (4294967295). `fieldSetStart` on a spec points to the first
   * field index of its group.
   */
  readonly fieldSets: ReadonlyArray<number>;
  readonly paths: ReadonlyArray<CratePathEntry>;
  readonly specs: ReadonlyArray<CrateSpec>;
  /** The original source buffer; needed for resolving non-inlined ValueReps. */
  readonly source: Uint8Array;
};

const FIELDSET_SENTINEL = 0xFFFFFFFF;

// -- Public entry -------------------------------------------------------------

export const parseUsdcCrate = (buffer: ArrayBuffer | Uint8Array): CrateFile => {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const r = new BinaryReader(u8);

  // Header
  for (let i = 0; i < 8; i += 1) {
    if (r.u8At() !== MAGIC[i]) throw new UsdcParseError('not a USDC file (bad magic)');
  }
  const major = r.u8At();
  const minor = r.u8At();
  const patch = r.u8At();
  r.skip(5); // unused
  const version: CrateVersion = { major, minor, patch };
  if (!versionGte(version, 8, 0)) {
    throw new UsdcParseError(`USDC version ${major}.${minor}.${patch} is below the minimum 0.8.0`);
  }
  if (!(major === 0 && minor <= 12)) {
    // Be permissive; warn via thrown for now.
    throw new UsdcParseError(`USDC version ${major}.${minor}.${patch} is above the supported 0.12.x`);
  }

  // Bootstrap
  const tocOffset = r.u64();
  r.skip(8); // reserved

  // Table of contents
  r.seek(tocOffset);
  const tocCount = r.u64();
  type TocEntry = { name: string; start: number; size: number };
  const toc: TocEntry[] = [];
  for (let i = 0; i < tocCount; i += 1) {
    const name = r.fixedAscii(16);
    const start = r.u64();
    const size = r.u64();
    toc.push({ name, start, size });
  }

  const findSection = (name: string): TocEntry | undefined =>
    toc.find((e) => e.name === name);

  // Sections may not all be present.
  const tokensSec = findSection('TOKENS');
  const stringsSec = findSection('STRINGS');
  const fieldsSec = findSection('FIELDS');
  const fieldSetsSec = findSection('FIELDSETS');
  const pathsSec = findSection('PATHS');
  const specsSec = findSection('SPECS');

  const tokens = tokensSec ? readTokensSection(u8, tokensSec) : [''];
  const strings = stringsSec ? readStringsSection(u8, stringsSec, tokens) : [];
  const fields = fieldsSec ? readFieldsSection(u8, fieldsSec) : [];
  const fieldSets = fieldSetsSec ? readFieldSetsSection(u8, fieldSetsSec) : [];
  const paths = pathsSec ? readPathsSection(u8, pathsSec, tokens) : [];
  const specs = specsSec ? readSpecsSection(u8, specsSec) : [];

  return { version, tokens, strings, fields, fieldSets, paths, specs, source: u8 };
};

// -- Section readers ----------------------------------------------------------

const readTokensSection = (
  src: Uint8Array,
  sec: { start: number; size: number },
): string[] => {
  const r = new BinaryReader(src, sec.start, sec.size);
  const numTokens = r.u64();
  const uncompressed = r.u64();
  const compressed = r.u64();
  const blob = r.bytes(compressed);
  const data = usdcLz4Decompress(blob, uncompressed);
  const tokens: string[] = new Array(numTokens);
  let pos = 0;
  for (let i = 0; i < numTokens; i += 1) {
    let end = pos;
    while (end < data.length && data[end] !== 0) end += 1;
    tokens[i] = decodeUtf8(data.subarray(pos, end));
    pos = end + 1;
  }
  return tokens;
};

const readStringsSection = (
  src: Uint8Array,
  sec: { start: number; size: number },
  tokens: ReadonlyArray<string>,
): string[] => {
  const r = new BinaryReader(src, sec.start, sec.size);
  const num = r.u64();
  const out: string[] = new Array(num);
  for (let i = 0; i < num; i += 1) {
    const idx = r.u32();
    out[i] = tokens[idx] ?? '';
  }
  return out;
};

const readFieldsSection = (
  src: Uint8Array,
  sec: { start: number; size: number },
): CrateField[] => {
  const r = new BinaryReader(src, sec.start, sec.size);
  const numFields = r.u64();
  // Compressed integer array of token indices: u64 compressedSize + LZ4(payload).
  const tokenIdxCompressed = r.u64();
  const tokenIdxBlob = r.bytes(tokenIdxCompressed);
  const tokenIndices = decodeCompressedIntArray(tokenIdxBlob, numFields, 'i32');
  // Then u64 dataSize + LZ4(value reps).
  const dataSize = r.u64();
  const repsBlob = r.bytes(dataSize);
  const repsBytes = usdcLz4Decompress(repsBlob, numFields * 8);
  const repsReader = new BinaryReader(repsBytes);
  const fields: CrateField[] = new Array(numFields);
  for (let i = 0; i < numFields; i += 1) {
    const raw = repsReader.u64Big();
    fields[i] = { tokenIndex: tokenIndices[i]!, valueRep: decodeValueRep(raw) };
  }
  return fields;
};

const readFieldSetsSection = (
  src: Uint8Array,
  sec: { start: number; size: number },
): number[] => {
  const r = new BinaryReader(src, sec.start, sec.size);
  const num = r.u64();
  const compSize = r.u64();
  const blob = r.bytes(compSize);
  // Field set indices are stored as u32 with sentinel 0xFFFFFFFF; the spec
  // calls for the compressed-integer-array algorithm. We treat them as i32
  // and re-interpret 0xFFFFFFFF (= -1 signed) as the sentinel.
  const decoded = decodeCompressedIntArray(blob, num, 'i32');
  return decoded.map((v) => (v < 0 ? FIELDSET_SENTINEL : v));
};

const readPathsSection = (
  src: Uint8Array,
  sec: { start: number; size: number },
  tokens: ReadonlyArray<string>,
): CratePathEntry[] => {
  const r = new BinaryReader(src, sec.start, sec.size);
  const numPaths = r.u64();
  // OpenUSD's `_ReadCompressedPaths` writes a second `numPathsHere` u64 before
  // the compressed arrays. The published spec omits this, but real files have
  // it (and it equals `numPaths` in practice).
  const numPathsHere = r.u64();
  const arrayCount = numPathsHere || numPaths;
  const pathIdxCompSize = r.u64();
  const pathIdxBlob = r.bytes(pathIdxCompSize);
  const pathIndices = decodeCompressedIntArray(pathIdxBlob, arrayCount, 'i32');
  const elemCompSize = r.u64();
  const elemBlob = r.bytes(elemCompSize);
  const elemIndices = decodeCompressedIntArray(elemBlob, arrayCount, 'i32');
  const jumpsCompSize = r.u64();
  const jumpsBlob = r.bytes(jumpsCompSize);
  const jumps = decodeCompressedIntArray(jumpsBlob, arrayCount, 'i32');

  // Reconstruct paths via the recursive algorithm in §16.3.8.4.5.4.
  const out: CratePathEntry[] = new Array(arrayCount);
  type Frame = { x: number; parentPathStr: string; parentPathIdx: number };
  const stack: Frame[] = [{ x: 0, parentPathStr: '', parentPathIdx: -1 }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    let { x, parentPathStr, parentPathIdx } = frame;

    while (true) {
      if (x >= arrayCount) break;
      const pathIdx = pathIndices[x]!;
      const elem = elemIndices[x]!;

      let curPathStr: string;
      let isProperty = false;
      let elementStr = '';
      if (parentPathStr === '') {
        // Root: the very first element should be the absolute root '/'.
        // OpenUSD encodes it by leaving elem == 0; we synthesise '/' here.
        if (elem === 0) {
          curPathStr = '/';
        } else {
          // First actual prim under root.
          const tokenIdx = Math.abs(elem);
          isProperty = elem < 0;
          elementStr = tokens[tokenIdx] ?? '';
          curPathStr = isProperty ? `/.${elementStr}` : `/${elementStr}`;
        }
      } else {
        const tokenIdx = Math.abs(elem);
        isProperty = elem < 0;
        elementStr = tokens[tokenIdx] ?? '';
        const sep = isProperty ? '.' : (parentPathStr === '/' ? '' : '/');
        curPathStr = parentPathStr === '/' && !isProperty
          ? `/${elementStr}`
          : `${parentPathStr}${sep}${elementStr}`;
      }

      out[pathIdx] = {
        path: curPathStr,
        parent: parentPathIdx,
        isProperty,
        element: elementStr,
      };

      const jump = jumps[x]!;
      // jump table semantics (§16.3.8.4.5.3):
      //   >0 : sibling at x + jump
      //    0 : has only siblings (next entry is sibling)
      //   -1 : has only a child (next entry is the child)
      //   -2 : leaf node
      if (jump === -2) break;

      if (jump > 0) {
        // Next entry (x+1) is a child; (x+jump) is the next sibling.
        // Push the sibling for later, then recurse into the child.
        stack.push({ x: x + jump, parentPathStr, parentPathIdx });
        // Child uses current path as parent.
        parentPathStr = curPathStr;
        parentPathIdx = pathIdx;
        x += 1;
        continue;
      }
      if (jump === -1) {
        // Only a child follows; recurse into it.
        parentPathStr = curPathStr;
        parentPathIdx = pathIdx;
        x += 1;
        continue;
      }
      // jump === 0 — only siblings; next entry is a sibling at the same level.
      x += 1;
    }
  }

  return out;
};

const readSpecsSection = (
  src: Uint8Array,
  sec: { start: number; size: number },
): CrateSpec[] => {
  const r = new BinaryReader(src, sec.start, sec.size);
  const numSpecs = r.u64();
  const pathIdxCompSize = r.u64();
  const pathIdxBlob = r.bytes(pathIdxCompSize);
  const pathIndices = decodeCompressedIntArray(pathIdxBlob, numSpecs, 'i32');
  const fieldSetCompSize = r.u64();
  const fieldSetBlob = r.bytes(fieldSetCompSize);
  const fieldSetIndices = decodeCompressedIntArray(fieldSetBlob, numSpecs, 'i32');
  const formsCompSize = r.u64();
  const formsBlob = r.bytes(formsCompSize);
  const forms = decodeCompressedIntArray(formsBlob, numSpecs, 'i32');

  const out: CrateSpec[] = new Array(numSpecs);
  for (let i = 0; i < numSpecs; i += 1) {
    out[i] = {
      pathIndex: pathIndices[i]!,
      fieldSetStart: fieldSetIndices[i]!,
      form: forms[i]! >>> 0,
    };
  }
  return out;
};

/** Iterate the field indices of one spec's group inside the flat fieldSets array. */
export const fieldSetGroup = function* (
  fieldSets: ReadonlyArray<number>,
  start: number,
): Generator<number> {
  for (let i = start; i < fieldSets.length; i += 1) {
    const v = fieldSets[i]!;
    if (v === FIELDSET_SENTINEL) return;
    yield v;
  }
};
