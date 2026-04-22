// USDA value literal parser — see USD Core Spec §16.2.
//
// Reads value literals (scalars, tuples, arrays, dictionaries, list ops) from
// a `UsdaTokenizer`. Returns `UsdValue` instances ready to attach to attribute
// or metadata fields.

import {
  isArrayType,
  elementType,
  tupleStride,
  type UsdArray,
  type UsdAssetPath,
  type UsdElementType,
  type UsdListOp,
  type UsdTypeName,
  type UsdValue,
} from '../model';
import { UsdaTokenizer, type Token } from './Tokenizer';

export class UsdaValueError extends Error {
  constructor(message: string, line?: number, col?: number) {
    super(
      line !== undefined
        ? `USDA value parser at line ${line}:${col ?? '?'}: ${message}`
        : `USDA value parser: ${message}`,
    );
  }
}

/** Convenience wrapper holding a tokenizer + 1-token lookahead. */
export class TokenStream {
  private buffered: Token | null = null;
  private readonly tok: UsdaTokenizer;
  constructor(tok: UsdaTokenizer) {
    this.tok = tok;
  }

  next(): Token {
    if (this.buffered) {
      const t = this.buffered;
      this.buffered = null;
      return t;
    }
    return this.tok.next();
  }
  peek(): Token {
    if (!this.buffered) {
      this.buffered = this.tok.next();
    }
    return this.buffered;
  }
  expectPunct(p: string): Token {
    const t = this.next();
    if (t.kind !== 'punct' || t.value !== p) {
      throw new UsdaValueError(`expected '${p}' but got '${t.value}'`, t.line, t.col);
    }
    return t;
  }
  matchPunct(p: string): boolean {
    const t = this.peek();
    if (t.kind === 'punct' && t.value === p) {
      this.next();
      return true;
    }
    return false;
  }
  expectIdent(name?: string): Token {
    const t = this.next();
    if (t.kind !== 'ident' || (name !== undefined && t.value !== name)) {
      throw new UsdaValueError(
        name !== undefined
          ? `expected identifier '${name}' but got '${t.value}'`
          : `expected identifier but got '${t.value}'`,
        t.line,
        t.col,
      );
    }
    return t;
  }
}

const numberFromToken = (t: Token): number => {
  if (t.kind === 'ident' && (t.value === 'inf' || t.value === '-inf')) {
    return t.value === 'inf' ? Infinity : -Infinity;
  }
  if (t.kind === 'ident' && t.value === 'nan') return NaN;
  if (t.kind !== 'number') {
    throw new UsdaValueError(`expected number, got '${t.value}'`, t.line, t.col);
  }
  return Number(t.value);
};

const readSignedNumber = (s: TokenStream): number => {
  const peek = s.peek();
  if (peek.kind === 'punct' && (peek.value === '-' || peek.value === '+')) {
    s.next();
    const t = s.next();
    const n = numberFromToken(t);
    return peek.value === '-' ? -n : n;
  }
  const t = s.next();
  return numberFromToken(t);
};

/** Read a tuple literal '( a, b, c )' returning a flat number array. */
const readTuple = (s: TokenStream, expectedLanes: number): number[] => {
  s.expectPunct('(');
  const out: number[] = [];
  if (!s.matchPunct(')')) {
    out.push(readSignedNumber(s));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ')') break;
      out.push(readSignedNumber(s));
    }
    s.expectPunct(')');
  }
  if (out.length !== expectedLanes) {
    throw new UsdaValueError(
      `expected ${expectedLanes} components in tuple but got ${out.length}`,
    );
  }
  return out;
};

/** Read a nested-tuple matrix literal '((a,b),(c,d))'. */
const readMatrix = (s: TokenStream, rows: number, cols: number): number[] => {
  s.expectPunct('(');
  const out: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    const row = readTuple(s, cols);
    for (const v of row) out.push(v);
    if (r < rows - 1) {
      s.expectPunct(',');
    } else {
      // Allow trailing comma
      s.matchPunct(',');
    }
  }
  s.expectPunct(')');
  return out;
};

/** Read a quaternion literal: same shape as float4. */
const readQuat = (s: TokenStream): number[] => readTuple(s, 4);

/**
 * Parse a value literal whose USD type name is provided. The tokenizer is
 * positioned at the first token of the value.
 */
export const readUsdValue = (s: TokenStream, typeName: UsdTypeName): UsdValue => {
  if (isArrayType(typeName)) {
    return readArrayValue(s, typeName);
  }
  return readScalarValue(s, typeName as UsdElementType, typeName);
};

const readScalarValue = (
  s: TokenStream,
  elem: UsdElementType,
  fullType: UsdTypeName,
): UsdValue => {
  switch (elem) {
    case 'bool': {
      const t = s.next();
      if (t.kind === 'ident' && (t.value === 'true' || t.value === 'false')) {
        return { type: 'bool', value: t.value === 'true' };
      }
      if (t.kind === 'number' && (t.value === '0' || t.value === '1')) {
        return { type: 'bool', value: t.value === '1' };
      }
      throw new UsdaValueError(`expected bool literal, got '${t.value}'`, t.line, t.col);
    }
    case 'uchar':
    case 'int':
    case 'uint':
    case 'half':
    case 'float':
    case 'double':
    case 'timecode': {
      const v = readSignedNumber(s);
      return { type: elem, value: v };
    }
    case 'int64':
    case 'uint64': {
      // Permit either bigint or number-ish tokens; prefer number for typical use.
      const v = readSignedNumber(s);
      return { type: elem, value: v };
    }
    case 'string':
    case 'token': {
      const t = s.next();
      if (t.kind === 'string') return { type: elem, value: t.value };
      if (t.kind === 'ident') return { type: elem, value: t.value };
      throw new UsdaValueError(
        `expected ${elem} literal, got '${t.value}'`,
        t.line,
        t.col,
      );
    }
    case 'asset': {
      const t = s.next();
      if (t.kind !== 'asset') {
        throw new UsdaValueError(`expected asset literal, got '${t.value}'`, t.line, t.col);
      }
      const ap: UsdAssetPath = { authored: t.value, resolved: null };
      return { type: 'asset', value: ap };
    }
    case 'opaque':
      return { type: 'opaque' };
    default: {
      // Vector / matrix / quat / semantic vector
      const stride = tupleStride(elem);
      let lanes: number[];
      switch (elem) {
        case 'matrix2d': lanes = readMatrix(s, 2, 2); break;
        case 'matrix3d': lanes = readMatrix(s, 3, 3); break;
        case 'matrix4d': case 'frame4d': lanes = readMatrix(s, 4, 4); break;
        case 'quatf': case 'quatd': case 'quath': lanes = readQuat(s); break;
        default: lanes = readTuple(s, stride); break;
      }
      void fullType;
      return { type: elem, value: Float64Array.from(lanes) };
    }
  }
};

const readArrayValue = (s: TokenStream, fullType: UsdTypeName): UsdValue => {
  const elem = elementType(fullType);
  s.expectPunct('[');
  if (s.matchPunct(']')) {
    return emptyArrayValue(elem, fullType);
  }
  if (elem === 'string' || elem === 'token') {
    const items: string[] = [];
    items.push(readScalarStringy(s, elem));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ']') break;
      items.push(readScalarStringy(s, elem));
    }
    s.expectPunct(']');
    return { type: `${elem}[]`, value: items };
  }
  if (elem === 'asset') {
    const items: UsdAssetPath[] = [];
    items.push(readAssetPath(s));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ']') break;
      items.push(readAssetPath(s));
    }
    s.expectPunct(']');
    return { type: 'asset[]', value: items };
  }
  if (elem === 'bool') {
    const items: boolean[] = [];
    items.push(readBool(s));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ']') break;
      items.push(readBool(s));
    }
    s.expectPunct(']');
    return { type: 'bool[]', value: Uint8Array.from(items.map((b) => (b ? 1 : 0))) };
  }
  // Scalar number arrays / vector-matrix-quat arrays
  const isTuple = !['uchar', 'int', 'uint', 'int64', 'uint64', 'half', 'float', 'double', 'timecode'].includes(elem);
  if (!isTuple) {
    const nums: number[] = [];
    nums.push(readSignedNumber(s));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ']') break;
      nums.push(readSignedNumber(s));
    }
    s.expectPunct(']');
    return scalarNumberArrayValue(elem, fullType, nums);
  }
  // Tuple element arrays
  const stride = tupleStride(elem as never);
  const flat: number[] = [];
  flat.push(...readOneTupleElement(s, elem, stride));
  while (s.matchPunct(',')) {
    if (s.peek().kind === 'punct' && s.peek().value === ']') break;
    flat.push(...readOneTupleElement(s, elem, stride));
  }
  s.expectPunct(']');
  return { type: fullType as UsdArray['type'], value: Float64Array.from(flat) } as UsdValue;
};

const readOneTupleElement = (
  s: TokenStream,
  elem: UsdElementType,
  stride: number,
): number[] => {
  switch (elem) {
    case 'matrix2d': return readMatrix(s, 2, 2);
    case 'matrix3d': return readMatrix(s, 3, 3);
    case 'matrix4d': case 'frame4d': return readMatrix(s, 4, 4);
    default: return readTuple(s, stride);
  }
};

const readScalarStringy = (s: TokenStream, elem: 'string' | 'token'): string => {
  const t = s.next();
  if (t.kind === 'string' || t.kind === 'ident') return t.value;
  throw new UsdaValueError(`expected ${elem}, got '${t.value}'`, t.line, t.col);
};

const readAssetPath = (s: TokenStream): UsdAssetPath => {
  const t = s.next();
  if (t.kind !== 'asset') {
    throw new UsdaValueError(`expected asset path, got '${t.value}'`, t.line, t.col);
  }
  return { authored: t.value, resolved: null };
};

const readBool = (s: TokenStream): boolean => {
  const t = s.next();
  if (t.kind === 'ident' && (t.value === 'true' || t.value === 'false')) {
    return t.value === 'true';
  }
  if (t.kind === 'number' && (t.value === '0' || t.value === '1')) {
    return t.value === '1';
  }
  throw new UsdaValueError(`expected bool, got '${t.value}'`, t.line, t.col);
};

const scalarNumberArrayValue = (
  elem: UsdElementType,
  fullType: UsdTypeName,
  nums: number[],
): UsdValue => {
  switch (elem) {
    case 'uchar': return { type: 'uchar[]', value: Uint8Array.from(nums) };
    case 'int': return { type: 'int[]', value: Int32Array.from(nums) };
    case 'uint': return { type: 'uint[]', value: Uint32Array.from(nums) };
    case 'int64': return {
      type: 'int64[]',
      value: BigInt64Array.from(nums.map((n) => BigInt(Math.trunc(n)))),
    };
    case 'uint64': return {
      type: 'uint64[]',
      value: BigUint64Array.from(nums.map((n) => BigInt(Math.trunc(n)))),
    };
    case 'half':
    case 'float':
      return { type: `${elem}[]` as 'half[]' | 'float[]', value: Float32Array.from(nums) };
    case 'double':
    case 'timecode':
      return { type: `${elem}[]` as 'double[]' | 'timecode[]', value: Float64Array.from(nums) };
    default:
      throw new UsdaValueError(`scalarNumberArrayValue: unexpected element ${elem}`);
  }
  void fullType;
};

const emptyArrayValue = (elem: UsdElementType, fullType: UsdTypeName): UsdValue => {
  switch (elem) {
    case 'bool': return { type: 'bool[]', value: new Uint8Array(0) };
    case 'uchar': return { type: 'uchar[]', value: new Uint8Array(0) };
    case 'int': return { type: 'int[]', value: new Int32Array(0) };
    case 'uint': return { type: 'uint[]', value: new Uint32Array(0) };
    case 'int64': return { type: 'int64[]', value: new BigInt64Array(0) };
    case 'uint64': return { type: 'uint64[]', value: new BigUint64Array(0) };
    case 'half': case 'float': return { type: `${elem}[]` as 'half[]' | 'float[]', value: new Float32Array(0) };
    case 'double': case 'timecode': return { type: `${elem}[]` as 'double[]' | 'timecode[]', value: new Float64Array(0) };
    case 'string': case 'token': return { type: `${elem}[]` as 'string[]' | 'token[]', value: [] };
    case 'asset': return { type: 'asset[]', value: [] };
    default:
      return {
        type: fullType as UsdArray['type'],
        value: new Float64Array(0),
      } as UsdValue;
  }
};

// -- Untyped value reading (used inside metadata blocks where the type is not declared) ----

/**
 * Best-effort untyped value reader for metadata. Heuristics:
 *   - `true`/`false` → bool
 *   - numeric token → double
 *   - string → string
 *   - asset → asset
 *   - path → token (string carrying the path text)
 *   - `(`-prefixed → tuple of doubles (length 2/3/4/16…)
 *   - `[`-prefixed → array
 *   - `{`-prefixed → dictionary
 *   - `None` → undefined (caller handles)
 */
export const readUntypedValue = (s: TokenStream): UsdValue | undefined => {
  const t = s.peek();
  if (t.kind === 'ident' && t.value === 'None') {
    s.next();
    return undefined;
  }
  if (t.kind === 'ident' && (t.value === 'true' || t.value === 'false')) {
    s.next();
    return { type: 'bool', value: t.value === 'true' };
  }
  if (t.kind === 'number' || (t.kind === 'punct' && (t.value === '-' || t.value === '+'))) {
    return { type: 'double', value: readSignedNumber(s) };
  }
  if (t.kind === 'string') {
    s.next();
    return { type: 'string', value: t.value };
  }
  if (t.kind === 'asset') {
    s.next();
    return { type: 'asset', value: { authored: t.value, resolved: null } };
  }
  if (t.kind === 'path') {
    s.next();
    return { type: 'token', value: t.value };
  }
  if (t.kind === 'ident') {
    // bare identifier as token
    s.next();
    return { type: 'token', value: t.value };
  }
  if (t.kind === 'punct' && t.value === '(') {
    const nums: number[] = [];
    s.expectPunct('(');
    if (!s.matchPunct(')')) {
      nums.push(readSignedNumber(s));
      while (s.matchPunct(',')) {
        if (s.peek().kind === 'punct' && s.peek().value === ')') break;
        nums.push(readSignedNumber(s));
      }
      s.expectPunct(')');
    }
    // Untyped tuples are stored as flat float64; consumers that know the
    // semantic type can reinterpret. We tag them as the matching base vector.
    const baseTag = (
      nums.length === 2 ? 'double2'
        : nums.length === 3 ? 'double3'
          : nums.length === 4 ? 'double4'
            : nums.length === 16 ? 'matrix4d'
              : 'double'
    ) as UsdElementType;
    if (baseTag === 'double') {
      return { type: 'double', value: nums[0] ?? 0 };
    }
    return { type: baseTag as never, value: Float64Array.from(nums) } as UsdValue;
  }
  if (t.kind === 'punct' && t.value === '[') {
    // Heuristically parse as an untyped array; we capture as token[] for safety.
    s.next();
    const items: string[] = [];
    if (!s.matchPunct(']')) {
      items.push(stringifyValueLiteral(s));
      while (s.matchPunct(',')) {
        if (s.peek().kind === 'punct' && s.peek().value === ']') break;
        items.push(stringifyValueLiteral(s));
      }
      s.expectPunct(']');
    }
    return { type: 'token[]', value: items };
  }
  if (t.kind === 'punct' && t.value === '{') {
    return readDictionary(s);
  }
  s.next();
  return { type: 'token', value: t.value };
};

const stringifyValueLiteral = (s: TokenStream): string => {
  // Advance one logical literal and return its source-ish text. Used as a
  // fallback for untyped arrays in metadata so we never lose data.
  const buf: string[] = [];
  let depth = 0;
  while (true) {
    const t = s.peek();
    if (t.kind === 'eof') break;
    if (depth === 0 && t.kind === 'punct' && (t.value === ',' || t.value === ']' || t.value === ')')) {
      break;
    }
    s.next();
    if (t.kind === 'punct' && (t.value === '(' || t.value === '[' || t.value === '{')) depth += 1;
    if (t.kind === 'punct' && (t.value === ')' || t.value === ']' || t.value === '}')) depth -= 1;
    buf.push(t.value);
  }
  return buf.join(' ');
};

/**
 * Read a USDA dictionary literal `{ <type> name = value ... }`. Type tokens
 * inside dictionaries are mandatory in the spec; we use them to dispatch into
 * `readUsdValue`. If the type token is missing, we fall back to untyped.
 */
export const readDictionary = (s: TokenStream): UsdValue => {
  s.expectPunct('{');
  const entries: Record<string, UsdValue> = {};
  while (!s.matchPunct('}')) {
    // Optional 'custom' qualifier
    if (s.peek().kind === 'ident' && s.peek().value === 'custom') s.next();

    // Type token: identifier potentially followed by '[]'
    let typeName: UsdTypeName | undefined;
    const first = s.peek();
    if (first.kind === 'ident' && first.value !== 'None') {
      const baseTok = s.next();
      let typeStr = baseTok.value;
      if (s.matchPunct('[')) {
        s.expectPunct(']');
        typeStr += '[]';
      }
      typeName = typeStr as UsdTypeName;
    }
    // Name (string or identifier)
    const nameTok = s.next();
    let name: string;
    if (nameTok.kind === 'string') name = nameTok.value;
    else if (nameTok.kind === 'ident') name = nameTok.value;
    else {
      throw new UsdaValueError(`expected dict key, got '${nameTok.value}'`, nameTok.line, nameTok.col);
    }
    s.expectPunct('=');
    const value = typeName ? readUsdValue(s, typeName) : readUntypedValue(s);
    if (value !== undefined) entries[name] = value;
    // Optional separator (comma, newline, semicolon)
    s.matchPunct(',');
    s.matchPunct(';');
  }
  return { type: 'dictionary', entries };
};

// -- List op readers used inside metadata blocks ------------------------------

export type ListOpArc = 'add' | 'append' | 'prepend' | 'delete' | 'reorder' | 'explicit';

export const composeListOp = <T>(
  acc: UsdListOp<T> | undefined,
  arc: ListOpArc,
  items: ReadonlyArray<T>,
): UsdListOp<T> => {
  if (arc === 'explicit') {
    return { form: 'explicit', explicit: items };
  }
  const base = acc && acc.form === 'composable' ? acc : { form: 'composable' as const };
  switch (arc) {
    case 'add':
    case 'append':
      return {
        ...base,
        form: 'composable',
        appended: [...(base.appended ?? []), ...items],
      };
    case 'prepend':
      return {
        ...base,
        form: 'composable',
        prepended: [...(base.prepended ?? []), ...items],
      };
    case 'delete':
      return {
        ...base,
        form: 'composable',
        deleted: [...(base.deleted ?? []), ...items],
      };
    case 'reorder':
      return {
        ...base,
        form: 'composable',
        ordered: [...items],
      };
  }
};
