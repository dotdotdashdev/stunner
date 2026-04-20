// USDA layer parser — see USD Core Spec §16.2.
//
// Parses a USDA text file into a `LayerSpec`. Supports the constructs needed
// by real-world assets and by our composition tests:
//   - `#usda 1.0` magic header
//   - layer-level metadata block `(...)` (defaultPrim, subLayers, customData,
//     metersPerUnit, upAxis, startTimeCode, endTimeCode, framesPerSecond, …)
//   - prim specs (`def`, `over`, `class`) with optional type token and
//     metadata block
//   - attribute decls with optional `uniform`/`custom` qualifiers,
//     `.timeSamples = {...}`, `.connect = </path>`, attribute metadata
//   - relationship decls (`rel name = </p>`, `rel name = [</a>, </b>]`,
//     `add/append/prepend/delete rel name = ...`)
//   - composition arc list ops in metadata blocks
//   - variant set blocks `variantSet "name" = { "v" { ... } }`
//   - dictionary literals
//
// Out of scope for v1 (intentional):
//   - splines (1.0.0+ optional feature)
//   - `add`/`append`/`prepend`/`delete` on attribute time samples
//   - schema attribute fallback inference (we keep authored typeName as-is)

import {
  type AttributeSpec,
  type LayerSpec,
  type PrimSpec,
  type PrimSpecifier,
  type PropertySpec,
  type RelationshipSpec,
  type UsdLayerOffset,
  type UsdListOp,
  type UsdReference,
  type UsdValue,
  type VariantSetSpec,
  type VariantSpec,
} from '../model';
import {
  TokenStream,
  UsdaValueError,
  composeListOp,
  readDictionary,
  readUntypedValue,
  readUsdValue,
  type ListOpArc,
} from './Values';
import { UsdaTokenizer, type Token } from './Tokenizer';

export class UsdaParseError extends Error {
  constructor(message: string, line?: number, col?: number) {
    super(
      line !== undefined
        ? `USDA parse error at ${line}:${col ?? '?'}: ${message}`
        : `USDA parse error: ${message}`,
    );
  }
}

export type ParseUsdaOptions = {
  /** Layer identifier; stored on the resulting LayerSpec. */
  readonly identifier?: string;
};

/** Top-level entry point. Parse a complete `.usda` source string. */
export const parseUsda = (source: string, options: ParseUsdaOptions = {}): LayerSpec => {
  const stream = new TokenStream(new UsdaTokenizer(consumeMagicHeader(source)));
  const layerMeta = parseOptionalMetadataBlock(stream);
  const rootPrims: PrimSpec[] = [];
  while (stream.peek().kind !== 'eof') {
    rootPrims.push(parsePrimSpec(stream));
  }
  return buildLayerSpec(options.identifier ?? '', layerMeta, rootPrims);
};

// -- Magic header -------------------------------------------------------------

const MAGIC_RE = /^#usda\s+\d+\.\d+\s*\n?/;

const consumeMagicHeader = (source: string): string => {
  const m = source.match(MAGIC_RE);
  if (!m) {
    // Tolerate missing header but warn at parse time via the first call site.
    return source;
  }
  return source.slice(m[0].length);
};

// -- Metadata block (...) -----------------------------------------------------

type ParsedMetadata = {
  fields: Record<string, UsdValue>;
  references?: UsdListOp<UsdReference>;
  payloads?: UsdListOp<UsdReference>;
  inherits?: UsdListOp<string>;
  specializes?: UsdListOp<string>;
  subLayers?: ReadonlyArray<{ assetPath: string; layerOffset?: UsdLayerOffset }>;
  variantSets?: UsdListOp<string>;
  primOrder?: UsdListOp<string>;
  propertyOrder?: UsdListOp<string>;
  variantSelection?: Record<string, string>;
};

const emptyMetadata = (): ParsedMetadata => ({ fields: {} });

const parseOptionalMetadataBlock = (s: TokenStream): ParsedMetadata => {
  if (!s.matchPunct('(')) return emptyMetadata();
  const meta = emptyMetadata();
  while (!s.matchPunct(')')) {
    parseMetadataEntry(s, meta);
  }
  return meta;
};

const parseMetadataEntry = (s: TokenStream, meta: ParsedMetadata): void => {
  // Metadata entries inside a metadata block can be:
  //   ident = value            → simple field
  //   `add|append|prepend|delete|reorder` ident = value  → list op
  //   `<ident>` may also be a string-literal docstring on its own
  const peek = s.peek();
  if (peek.kind === 'string') {
    s.next();
    meta.fields['documentation'] = { type: 'string', value: peek.value };
    s.matchPunct(',');
    s.matchPunct(';');
    return;
  }

  let arc: ListOpArc = 'explicit';
  let nameTok: Token = peek;
  if (peek.kind === 'ident') {
    if (peek.value === 'add' || peek.value === 'append' || peek.value === 'prepend' || peek.value === 'delete' || peek.value === 'reorder') {
      arc = peek.value as ListOpArc;
      s.next();
      nameTok = s.next();
    } else {
      s.next();
    }
  } else {
    throw new UsdaParseError(
      `unexpected token in metadata: '${peek.value}'`,
      peek.line,
      peek.col,
    );
  }

  if (nameTok.kind !== 'ident') {
    throw new UsdaParseError(
      `expected metadata field name, got '${nameTok.value}'`,
      nameTok.line,
      nameTok.col,
    );
  }
  const name = nameTok.value;
  s.expectPunct('=');

  if (name === 'references' || name === 'payloads') {
    const items = readReferenceListOrSingle(s);
    if (name === 'references') {
      meta.references = composeListOp(meta.references, arc, items);
    } else {
      meta.payloads = composeListOp(meta.payloads, arc, items);
    }
  } else if (name === 'inherits' || name === 'specializes' || name === 'primOrder' || name === 'propertyOrder' || name === 'variantSets') {
    const items = readPathOrTokenList(s);
    const target: keyof ParsedMetadata = name as keyof ParsedMetadata;
    (meta[target] as UsdListOp<string>) = composeListOp(
      (meta[target] as UsdListOp<string> | undefined),
      arc,
      items,
    );
  } else if (name === 'subLayers') {
    meta.subLayers = readSubLayers(s);
  } else if (name === 'variants') {
    const dict = readDictionary(s);
    if (dict.type === 'dictionary') {
      const sel: Record<string, string> = {};
      for (const [k, v] of Object.entries(dict.entries)) {
        if (v.type === 'string' || v.type === 'token') sel[k] = v.value;
      }
      meta.variantSelection = sel;
    }
  } else {
    const value = readUntypedValue(s);
    if (value !== undefined) meta.fields[name] = value;
  }

  s.matchPunct(',');
  s.matchPunct(';');
};

const readReferenceListOrSingle = (s: TokenStream): UsdReference[] => {
  if (s.peek().kind === 'ident' && s.peek().value === 'None') {
    s.next();
    return [];
  }
  if (s.peek().kind === 'punct' && s.peek().value === '[') {
    s.next();
    const refs: UsdReference[] = [];
    if (!s.matchPunct(']')) {
      refs.push(readSingleReference(s));
      while (s.matchPunct(',')) {
        if (s.peek().kind === 'punct' && s.peek().value === ']') break;
        refs.push(readSingleReference(s));
      }
      s.expectPunct(']');
    }
    return refs;
  }
  return [readSingleReference(s)];
};

const readSingleReference = (s: TokenStream): UsdReference => {
  let assetPath = '';
  let primPath = '';
  let layerOffset: UsdLayerOffset | undefined;

  const t = s.peek();
  if (t.kind === 'asset') {
    s.next();
    assetPath = t.value;
  }
  if (s.peek().kind === 'path') {
    primPath = s.next().value;
  }
  if (s.peek().kind === 'punct' && s.peek().value === '(') {
    // Reference metadata block: (offset = .., scale = ..)
    s.next();
    let offset = 0;
    let scale = 1;
    while (!s.matchPunct(')')) {
      const k = s.next();
      if (k.kind !== 'ident') {
        throw new UsdaParseError(`bad reference metadata key '${k.value}'`, k.line, k.col);
      }
      s.expectPunct('=');
      const v = readUntypedValue(s);
      if (v && (v.type === 'double' || v.type === 'float' || v.type === 'half')) {
        if (k.value === 'offset') offset = v.value as number;
        if (k.value === 'scale') scale = v.value as number;
      }
      s.matchPunct(',');
      s.matchPunct(';');
    }
    layerOffset = { offset, scale };
  }
  return { assetPath, primPath, layerOffset };
};

const readPathOrTokenList = (s: TokenStream): string[] => {
  if (s.peek().kind === 'ident' && s.peek().value === 'None') {
    s.next();
    return [];
  }
  if (s.peek().kind === 'path') {
    return [s.next().value];
  }
  if (s.peek().kind === 'string' || s.peek().kind === 'ident') {
    return [s.next().value];
  }
  s.expectPunct('[');
  const out: string[] = [];
  if (!s.matchPunct(']')) {
    out.push(readOnePathOrToken(s));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ']') break;
      out.push(readOnePathOrToken(s));
    }
    s.expectPunct(']');
  }
  return out;
};

const readOnePathOrToken = (s: TokenStream): string => {
  const t = s.next();
  if (t.kind === 'path' || t.kind === 'string' || t.kind === 'ident') return t.value;
  throw new UsdaParseError(`expected path/token, got '${t.value}'`, t.line, t.col);
};

const readSubLayers = (
  s: TokenStream,
): ReadonlyArray<{ assetPath: string; layerOffset?: UsdLayerOffset }> => {
  if (s.peek().kind === 'ident' && s.peek().value === 'None') {
    s.next();
    return [];
  }
  s.expectPunct('[');
  const out: Array<{ assetPath: string; layerOffset?: UsdLayerOffset }> = [];
  if (!s.matchPunct(']')) {
    out.push(readOneSubLayer(s));
    while (s.matchPunct(',')) {
      if (s.peek().kind === 'punct' && s.peek().value === ']') break;
      out.push(readOneSubLayer(s));
    }
    s.expectPunct(']');
  }
  return out;
};

const readOneSubLayer = (
  s: TokenStream,
): { assetPath: string; layerOffset?: UsdLayerOffset } => {
  const t = s.next();
  if (t.kind !== 'asset') {
    throw new UsdaParseError(`expected asset path, got '${t.value}'`, t.line, t.col);
  }
  let layerOffset: UsdLayerOffset | undefined;
  if (s.peek().kind === 'punct' && s.peek().value === '(') {
    s.next();
    let offset = 0;
    let scale = 1;
    while (!s.matchPunct(')')) {
      const k = s.next();
      if (k.kind !== 'ident') {
        throw new UsdaParseError(`bad subLayer metadata key '${k.value}'`, k.line, k.col);
      }
      s.expectPunct('=');
      const v = readUntypedValue(s);
      if (v && (v.type === 'double' || v.type === 'float' || v.type === 'half')) {
        if (k.value === 'offset') offset = v.value as number;
        if (k.value === 'scale') scale = v.value as number;
      }
      s.matchPunct(',');
      s.matchPunct(';');
    }
    layerOffset = { offset, scale };
  }
  return { assetPath: t.value, layerOffset };
};

// -- Prim specs ---------------------------------------------------------------

const PRIM_SPECIFIERS = new Set<PrimSpecifier>(['def', 'over', 'class']);

const parsePrimSpec = (s: TokenStream): PrimSpec => {
  const specTok = s.next();
  if (specTok.kind !== 'ident' || !PRIM_SPECIFIERS.has(specTok.value as PrimSpecifier)) {
    throw new UsdaParseError(
      `expected def/over/class, got '${specTok.value}'`,
      specTok.line,
      specTok.col,
    );
  }
  const specifier = specTok.value as PrimSpecifier;

  // Optional type name: an identifier that is NOT a string literal (string
  // literals are the prim name).
  let typeName = '';
  if (s.peek().kind === 'ident') {
    typeName = s.next().value;
  }

  const nameTok = s.next();
  if (nameTok.kind !== 'string') {
    throw new UsdaParseError(
      `expected prim name string, got '${nameTok.value}'`,
      nameTok.line,
      nameTok.col,
    );
  }
  const name = nameTok.value;

  const meta = parseOptionalMetadataBlock(s);

  const properties: PropertySpec[] = [];
  const children: PrimSpec[] = [];
  const variantSets: VariantSetSpec[] = [];

  s.expectPunct('{');
  while (!s.matchPunct('}')) {
    parsePrimBody(s, properties, children, variantSets);
  }

  const active = pickBool(meta.fields, 'active');
  const instanceable = pickBool(meta.fields, 'instanceable');
  const kind = pickString(meta.fields, 'kind');
  const purpose = pickString(meta.fields, 'purpose');

  return {
    specifier,
    name,
    typeName,
    active,
    instanceable,
    kind,
    purpose,
    children,
    properties,
    variantSets,
    variantSelection: meta.variantSelection,
    references: meta.references,
    payloads: meta.payloads,
    inherits: meta.inherits,
    specializes: meta.specializes,
    primOrder: meta.primOrder,
    propertyOrder: meta.propertyOrder,
    metadata: meta.fields,
  };
};

const pickBool = (fields: Record<string, UsdValue>, key: string): boolean | undefined => {
  const v = fields[key];
  if (!v) return undefined;
  if (v.type === 'bool') return v.value;
  return undefined;
};
const pickString = (fields: Record<string, UsdValue>, key: string): string | undefined => {
  const v = fields[key];
  if (!v) return undefined;
  if (v.type === 'string' || v.type === 'token') return v.value;
  return undefined;
};

const parsePrimBody = (
  s: TokenStream,
  properties: PropertySpec[],
  children: PrimSpec[],
  variantSets: VariantSetSpec[],
): void => {
  // Skip stray semicolons.
  if (s.matchPunct(';')) return;

  const peek = s.peek();
  if (peek.kind === 'string') {
    // Docstring: treat as metadata on next field; but with no anchor we simply
    // consume and ignore (USDA tolerates this in places).
    s.next();
    return;
  }
  if (peek.kind !== 'ident') {
    throw new UsdaParseError(
      `unexpected token in prim body: '${peek.value}'`,
      peek.line,
      peek.col,
    );
  }
  const word = peek.value;
  if (word === 'def' || word === 'over' || word === 'class') {
    children.push(parsePrimSpec(s));
    return;
  }
  if (word === 'variantSet') {
    variantSets.push(parseVariantSet(s));
    return;
  }
  // Property declaration. Could be:
  //   uniform <type> name = value
  //   custom <type> name = value
  //   <type> name = value
  //   rel name = <path>
  //   add rel name = ...
  //   add/append/prepend/delete <type>?  attr.timeSamples = ...   (rare)
  //   name.timeSamples = { ... }
  //   name.connect = </path>
  //
  // We dispatch on the first identifier(s).
  parseAttributeOrRelationship(s, properties);
};

// -- Variant sets -------------------------------------------------------------

const parseVariantSet = (s: TokenStream): VariantSetSpec => {
  s.expectIdent('variantSet');
  const nameTok = s.next();
  if (nameTok.kind !== 'string') {
    throw new UsdaParseError(`variantSet expects string name`, nameTok.line, nameTok.col);
  }
  s.expectPunct('=');
  s.expectPunct('{');
  const variants: VariantSpec[] = [];
  while (!s.matchPunct('}')) {
    const vTok = s.next();
    if (vTok.kind !== 'string') {
      throw new UsdaParseError(`variant name must be a string`, vTok.line, vTok.col);
    }
    parseOptionalMetadataBlock(s); // discarded; variant-level metadata is rare
    s.expectPunct('{');
    const props: PropertySpec[] = [];
    const childPrims: PrimSpec[] = [];
    const childVariantSets: VariantSetSpec[] = [];
    while (!s.matchPunct('}')) {
      parsePrimBody(s, props, childPrims, childVariantSets);
    }
    const innerPrim: PrimSpec = {
      specifier: 'over',
      name: '',
      typeName: '',
      children: childPrims,
      properties: props,
      variantSets: childVariantSets,
    };
    variants.push({ name: vTok.value, prim: innerPrim });
  }
  return { name: nameTok.value, variants };
};

// -- Attributes / relationships ----------------------------------------------

const VARIABILITY_TOKENS = new Set(['uniform', 'varying']);
const QUALIFIER_TOKENS = new Set([
  'custom', 'uniform', 'varying',
  'add', 'append', 'prepend', 'delete', 'reorder',
]);
const ATTR_LISTOP_KEYWORDS = new Set(['add', 'append', 'prepend', 'delete', 'reorder']);

const parseAttributeOrRelationship = (s: TokenStream, properties: PropertySpec[]): void => {
  // Tokenize the prefix qualifiers / type / name in a single sweep.
  const tokens: Token[] = [];
  while (true) {
    const t = s.peek();
    if (t.kind !== 'ident') break;
    tokens.push(t);
    s.next();
    if (!QUALIFIER_TOKENS.has(t.value)) break;
  }

  // Detect 'rel' relationship keyword.
  let custom = false;
  let arc: ListOpArc | null = null;
  let variability: 'uniform' | 'varying' = 'varying';
  let lastKeyword: string | null = null;

  let i = 0;
  while (i < tokens.length) {
    const v = tokens[i]!.value;
    if (v === 'custom') custom = true;
    else if (VARIABILITY_TOKENS.has(v)) variability = v as 'uniform' | 'varying';
    else if (ATTR_LISTOP_KEYWORDS.has(v)) arc = v as ListOpArc;
    else { lastKeyword = v; break; }
    i += 1;
  }

  if (lastKeyword === 'rel') {
    parseRelationship(s, custom, arc, properties);
    return;
  }

  if (lastKeyword === null) {
    throw new UsdaParseError('expected attribute type or rel');
  }

  // The remaining shape is `<type> <name>` or `<type>[] <name>` or
  // `<name>.timeSamples` / `<name>.connect`. If `lastKeyword` looks like a
  // reserved schema field continuation, we treat it as the typeName.
  let typeName: string = lastKeyword;
  if (s.matchPunct('[')) {
    s.expectPunct(']');
    typeName += '[]';
  }

  // Property name (identifier with possible namespacing via ':')
  const nameTok = s.next();
  if (nameTok.kind !== 'ident') {
    throw new UsdaParseError(
      `expected attribute name, got '${nameTok.value}'`,
      nameTok.line,
      nameTok.col,
    );
  }
  let name = nameTok.value;
  while (s.peek().kind === 'punct' && s.peek().value === ':') {
    s.next();
    const part = s.next();
    if (part.kind !== 'ident') {
      throw new UsdaParseError('expected ident after ":"', part.line, part.col);
    }
    name += ':' + part.value;
  }

  // Optional .timeSamples / .connect / .default suffix
  let suffix: 'value' | 'timeSamples' | 'connect' = 'value';
  if (s.peek().kind === 'punct' && s.peek().value === '.') {
    s.next();
    const sufTok = s.next();
    if (sufTok.kind !== 'ident') {
      throw new UsdaParseError('expected suffix after ".", got ' + sufTok.value, sufTok.line, sufTok.col);
    }
    if (sufTok.value === 'timeSamples') suffix = 'timeSamples';
    else if (sufTok.value === 'connect') suffix = 'connect';
    else if (sufTok.value === 'default') suffix = 'value';
    else throw new UsdaParseError(`unknown attr suffix '${sufTok.value}'`, sufTok.line, sufTok.col);
  }

  // Existing AttributeSpec (if any) for this name — compose into it.
  const existingIdx = properties.findIndex((p) => p.kind === 'attribute' && p.name === name);
  let existing: AttributeSpec | undefined =
    existingIdx >= 0 ? (properties[existingIdx] as AttributeSpec) : undefined;

  // No '=' means a declaration-only line; record an empty attribute.
  if (!s.matchPunct('=')) {
    if (!existing) {
      const decl: AttributeSpec = {
        kind: 'attribute',
        name,
        typeName: typeName as AttributeSpec['typeName'],
        variability,
        custom,
      };
      properties.push(decl);
    }
    parseOptionalAttributeMetadata(s, /* attach to last */ name, properties);
    return;
  }

  if (suffix === 'connect') {
    const items = readPathOrTokenList(s);
    const connections = composeListOp(existing?.connections, arc ?? 'explicit', items);
    upsertAttribute(properties, existingIdx, {
      kind: 'attribute',
      name,
      typeName: typeName as AttributeSpec['typeName'],
      variability,
      custom: existing?.custom ?? custom,
      defaultValue: existing?.defaultValue,
      timeSamples: existing?.timeSamples,
      connections,
      metadata: existing?.metadata,
    });
    parseOptionalAttributeMetadata(s, name, properties);
    return;
  }

  if (suffix === 'timeSamples') {
    const samples = parseTimeSamples(s, typeName as AttributeSpec['typeName']);
    upsertAttribute(properties, existingIdx, {
      kind: 'attribute',
      name,
      typeName: typeName as AttributeSpec['typeName'],
      variability,
      custom: existing?.custom ?? custom,
      defaultValue: existing?.defaultValue,
      timeSamples: samples,
      connections: existing?.connections,
      metadata: existing?.metadata,
    });
    parseOptionalAttributeMetadata(s, name, properties);
    return;
  }

  // Default value
  let value: UsdValue | undefined;
  if (s.peek().kind === 'ident' && s.peek().value === 'None') {
    s.next();
    value = undefined;
  } else {
    value = readUsdValue(s, typeName as AttributeSpec['typeName']);
  }
  upsertAttribute(properties, existingIdx, {
    kind: 'attribute',
    name,
    typeName: typeName as AttributeSpec['typeName'],
    variability,
    custom: existing?.custom ?? custom,
    defaultValue: value,
    timeSamples: existing?.timeSamples,
    connections: existing?.connections,
    metadata: existing?.metadata,
  });
  parseOptionalAttributeMetadata(s, name, properties);
};

const upsertAttribute = (
  properties: PropertySpec[],
  existingIdx: number,
  next: AttributeSpec,
): void => {
  if (existingIdx >= 0) properties[existingIdx] = next;
  else properties.push(next);
};

const parseOptionalAttributeMetadata = (
  s: TokenStream,
  forAttrName: string,
  properties: PropertySpec[],
): void => {
  if (!s.matchPunct('(')) return;
  const collected: Record<string, UsdValue> = {};
  while (!s.matchPunct(')')) {
    const t = s.peek();
    if (t.kind === 'string') { s.next(); s.matchPunct(','); s.matchPunct(';'); continue; }
    if (t.kind !== 'ident') {
      throw new UsdaParseError(`bad attr metadata token '${t.value}'`, t.line, t.col);
    }
    s.next();
    s.expectPunct('=');
    const v = readUntypedValue(s);
    if (v) collected[t.value] = v;
    s.matchPunct(',');
    s.matchPunct(';');
  }
  // Attach to the matching attribute spec.
  for (let i = properties.length - 1; i >= 0; i -= 1) {
    const p = properties[i]!;
    if (p.kind === 'attribute' && p.name === forAttrName) {
      const merged = { ...(p.metadata ?? {}), ...collected };
      properties[i] = { ...p, metadata: merged };
      return;
    }
  }
};

const parseTimeSamples = (
  s: TokenStream,
  typeName: AttributeSpec['typeName'],
): ReadonlyArray<{ time: number; value: UsdValue }> => {
  s.expectPunct('{');
  const samples: { time: number; value: UsdValue }[] = [];
  while (!s.matchPunct('}')) {
    const t = s.next();
    if (t.kind !== 'number' && !(t.kind === 'punct' && (t.value === '-' || t.value === '+'))) {
      throw new UsdaValueError(`expected timeSample key, got '${t.value}'`, t.line, t.col);
    }
    let time: number;
    if (t.kind === 'number') {
      time = Number(t.value);
    } else {
      const num = s.next();
      time = (t.value === '-' ? -1 : 1) * Number(num.value);
    }
    s.expectPunct(':');
    const value = readUsdValue(s, typeName);
    samples.push({ time, value });
    s.matchPunct(',');
    s.matchPunct(';');
  }
  samples.sort((a, b) => a.time - b.time);
  return samples;
};

const parseRelationship = (
  s: TokenStream,
  custom: boolean,
  arc: ListOpArc | null,
  properties: PropertySpec[],
): void => {
  const nameTok = s.next();
  if (nameTok.kind !== 'ident') {
    throw new UsdaParseError(`rel: expected name, got '${nameTok.value}'`, nameTok.line, nameTok.col);
  }
  let name = nameTok.value;
  while (s.peek().kind === 'punct' && s.peek().value === ':') {
    s.next();
    const part = s.next();
    if (part.kind !== 'ident') {
      throw new UsdaParseError('rel: expected ident after ":"', part.line, part.col);
    }
    name += ':' + part.value;
  }
  let targets: UsdListOp<string> | undefined;
  if (s.matchPunct('=')) {
    const items = readPathOrTokenList(s);
    targets = composeListOp(undefined, arc ?? 'explicit', items);
  }
  // Optional metadata block
  let metadata: Record<string, UsdValue> | undefined;
  if (s.matchPunct('(')) {
    metadata = {};
    while (!s.matchPunct(')')) {
      const t = s.peek();
      if (t.kind === 'string') { s.next(); continue; }
      if (t.kind !== 'ident') {
        throw new UsdaParseError(`bad rel metadata token '${t.value}'`, t.line, t.col);
      }
      s.next();
      s.expectPunct('=');
      const v = readUntypedValue(s);
      if (v) metadata[t.value] = v;
      s.matchPunct(',');
      s.matchPunct(';');
    }
  }
  const existingIdx = properties.findIndex((p) => p.kind === 'relationship' && p.name === name);
  const next: RelationshipSpec = {
    kind: 'relationship',
    name,
    custom,
    targets: existingIdx >= 0
      ? combineListOps((properties[existingIdx] as RelationshipSpec).targets, targets)
      : targets,
    metadata,
  };
  if (existingIdx >= 0) properties[existingIdx] = next;
  else properties.push(next);
};

const combineListOps = <T>(
  a: UsdListOp<T> | undefined,
  b: UsdListOp<T> | undefined,
): UsdListOp<T> | undefined => {
  if (!a) return b;
  if (!b) return a;
  if (b.form === 'explicit') return b;
  return composeListOp(a, 'append', b.appended ?? []);
};

// -- Layer assembly -----------------------------------------------------------

const buildLayerSpec = (
  identifier: string,
  meta: ParsedMetadata,
  rootPrims: ReadonlyArray<PrimSpec>,
): LayerSpec => {
  const f = meta.fields;
  return {
    identifier,
    format: 'usda',
    subLayers: meta.subLayers,
    defaultPrim: pickString(f, 'defaultPrim'),
    startTimeCode: pickNumber(f, 'startTimeCode'),
    endTimeCode: pickNumber(f, 'endTimeCode'),
    timeCodesPerSecond: pickNumber(f, 'timeCodesPerSecond'),
    framesPerSecond: pickNumber(f, 'framesPerSecond'),
    upAxis: pickString(f, 'upAxis') as 'Y' | 'Z' | undefined,
    metersPerUnit: pickNumber(f, 'metersPerUnit'),
    customLayerData: extractDict(f, 'customLayerData'),
    rootPrims,
  };
};

const pickNumber = (fields: Record<string, UsdValue>, key: string): number | undefined => {
  const v = fields[key];
  if (!v) return undefined;
  if (v.type === 'double' || v.type === 'float' || v.type === 'half'
    || v.type === 'int' || v.type === 'uint' || v.type === 'uchar' || v.type === 'timecode') {
    return v.value as number;
  }
  return undefined;
};

const extractDict = (
  fields: Record<string, UsdValue>,
  key: string,
): Record<string, UsdValue> | undefined => {
  const v = fields[key];
  if (!v || v.type !== 'dictionary') return undefined;
  return v.entries;
};
