// USD value type model — see USD Core Spec §6.
//
// Every USD attribute carries a typeName (e.g. "float", "point3f[]",
// "color3f[]"). At runtime we store values as a discriminated union so callers
// (the value resolver, the schema bridges) can branch on type without losing
// numeric precision. Array values use typed arrays where it is safe and
// space-efficient; for nested heterogeneous data (e.g. dictionaries) we use
// plain JS objects.
//
// This file intentionally does not implement value resolution / interpolation
// — that lives in `src/resolve/ValueResolver.ts` (Phase C8).

export type UsdScalarType =
  | 'bool'
  | 'uchar'
  | 'int'
  | 'uint'
  | 'int64'
  | 'uint64'
  | 'half'
  | 'float'
  | 'double'
  | 'timecode'
  | 'string'
  | 'token'
  | 'asset'
  | 'opaque';

export type UsdVectorBase =
  | 'float2' | 'float3' | 'float4'
  | 'double2' | 'double3' | 'double4'
  | 'half2' | 'half3' | 'half4'
  | 'int2' | 'int3' | 'int4';

export type UsdMatrixType = 'matrix2d' | 'matrix3d' | 'matrix4d' | 'frame4d';
export type UsdQuatType = 'quatf' | 'quatd' | 'quath';

/**
 * Semantic aliases (point3f, normal3f, vector3f, color3f/4f, texCoord2f/3f).
 * The wire encoding equals the underlying base vector type but the alias is
 * preserved so material/geometry bridges can branch on intent.
 */
export type UsdSemanticVector =
  | 'point3f' | 'point3d' | 'point3h'
  | 'normal3f' | 'normal3d' | 'normal3h'
  | 'vector3f' | 'vector3d' | 'vector3h'
  | 'color3f' | 'color3d' | 'color3h'
  | 'color4f' | 'color4d' | 'color4h'
  | 'texCoord2f' | 'texCoord2d' | 'texCoord2h'
  | 'texCoord3f' | 'texCoord3d' | 'texCoord3h';

export type UsdElementType =
  | UsdScalarType
  | UsdVectorBase
  | UsdMatrixType
  | UsdQuatType
  | UsdSemanticVector;

/** Full type name as it appears on an attribute. `[]` denotes array variant. */
export type UsdTypeName = UsdElementType | `${UsdElementType}[]`;

export const isArrayType = (t: UsdTypeName): boolean => t.endsWith('[]');
export const elementType = (t: UsdTypeName): UsdElementType =>
  (isArrayType(t) ? t.slice(0, -2) : t) as UsdElementType;

// -- Asset path ---------------------------------------------------------------

export type UsdAssetPath = {
  /** As authored (pre-resolution). */
  readonly authored: string;
  /**
   * Resolved location after asset resolution. Filled in by the resolver; null
   * until then.
   */
  readonly resolved: string | null;
};

// -- Value union --------------------------------------------------------------

/** A scalar boolean value. */
export type UsdBool = { readonly type: 'bool'; readonly value: boolean };
/** Any single-number scalar (int/float/double/half/timecode). */
export type UsdNumber = {
  readonly type:
    | 'uchar' | 'int' | 'uint' | 'int64' | 'uint64'
    | 'half' | 'float' | 'double' | 'timecode';
  readonly value: number;
};
export type UsdBigNumber = { readonly type: 'int64' | 'uint64'; readonly bigValue: bigint };
export type UsdString = { readonly type: 'string' | 'token'; readonly value: string };
export type UsdAsset = { readonly type: 'asset'; readonly value: UsdAssetPath };
/** Vector / matrix / quat — always backed by Float64Array for max precision. */
export type UsdTuple = {
  readonly type: UsdVectorBase | UsdMatrixType | UsdQuatType | UsdSemanticVector;
  readonly value: Float64Array;
};

/** Array values. Element type determines the typed array kind. */
export type UsdArray =
  | { readonly type: 'bool[]'; readonly value: Uint8Array }
  | { readonly type: 'uchar[]'; readonly value: Uint8Array }
  | { readonly type: 'int[]'; readonly value: Int32Array }
  | { readonly type: 'uint[]'; readonly value: Uint32Array }
  | { readonly type: 'int64[]'; readonly value: BigInt64Array }
  | { readonly type: 'uint64[]'; readonly value: BigUint64Array }
  | { readonly type: 'half[]' | 'float[]'; readonly value: Float32Array }
  | { readonly type: 'double[]' | 'timecode[]'; readonly value: Float64Array }
  | { readonly type: 'string[]' | 'token[]'; readonly value: string[] }
  | { readonly type: 'asset[]'; readonly value: UsdAssetPath[] }
  // Vector/matrix/quat arrays are stored as flat Float64Arrays; consumers
  // must know the element width (see `tupleStride`).
  | { readonly type: `${UsdVectorBase}[]` | `${UsdMatrixType}[]` | `${UsdQuatType}[]` | `${UsdSemanticVector}[]`; readonly value: Float64Array };

/** Dictionary value (USD's `dictionary` type). */
export type UsdDictionary = { readonly type: 'dictionary'; readonly entries: Record<string, UsdValue> };

/** Opaque value (rare; placeholder so serializers can round-trip). */
export type UsdOpaque = { readonly type: 'opaque' };

export type UsdValue =
  | UsdBool
  | UsdNumber
  | UsdBigNumber
  | UsdString
  | UsdAsset
  | UsdTuple
  | UsdArray
  | UsdDictionary
  | UsdOpaque;

/** Number of f64 lanes per element for tuple types. */
export const tupleStride = (
  t: UsdVectorBase | UsdMatrixType | UsdQuatType | UsdSemanticVector,
): number => {
  switch (t) {
    case 'float2': case 'double2': case 'half2': case 'int2':
    case 'texCoord2f': case 'texCoord2d': case 'texCoord2h':
      return 2;
    case 'float3': case 'double3': case 'half3': case 'int3':
    case 'point3f': case 'point3d': case 'point3h':
    case 'normal3f': case 'normal3d': case 'normal3h':
    case 'vector3f': case 'vector3d': case 'vector3h':
    case 'color3f': case 'color3d': case 'color3h':
    case 'texCoord3f': case 'texCoord3d': case 'texCoord3h':
      return 3;
    case 'float4': case 'double4': case 'half4': case 'int4':
    case 'color4f': case 'color4d': case 'color4h':
    case 'quatf': case 'quatd': case 'quath':
      return 4;
    case 'matrix2d':
      return 4;
    case 'matrix3d':
      return 9;
    case 'matrix4d': case 'frame4d':
      return 16;
  }
};

// -- List ops -----------------------------------------------------------------

/**
 * USD list ops (§6.6). Used by composition fields (`references`, `payloads`,
 * `inherits`, `specializes`, `subLayerPaths`, `targetPaths`, `primOrder`,
 * `propertyOrder`).
 *
 * A list op is *either* explicit (a finalised replacement list) *or* a
 * composable bundle of prepended/appended/deleted/ordered entries.
 */
export type UsdListOp<T> =
  | { readonly form: 'explicit'; readonly explicit: ReadonlyArray<T> }
  | {
    readonly form: 'composable';
    readonly prepended?: ReadonlyArray<T>;
    readonly appended?: ReadonlyArray<T>;
    readonly deleted?: ReadonlyArray<T>;
    readonly ordered?: ReadonlyArray<T>;
  };

/** Reduce a single composable list op to a stable iteration order. */
export const reduceListOp = <T>(op: UsdListOp<T>, eq: (a: T, b: T) => boolean = (a, b) => a === b): T[] => {
  if (op.form === 'explicit') {
    return [...op.explicit];
  }
  const out: T[] = [];
  const has = (item: T) => out.some((x) => eq(x, item));
  for (const item of op.prepended ?? []) {
    if (!has(item)) out.unshift(item);
  }
  for (const item of op.appended ?? []) {
    if (!has(item)) out.push(item);
  }
  for (const item of op.deleted ?? []) {
    const idx = out.findIndex((x) => eq(x, item));
    if (idx >= 0) out.splice(idx, 1);
  }
  if (op.ordered && op.ordered.length > 0) {
    out.sort((a, b) => {
      const ai = op.ordered!.findIndex((x) => eq(x, a));
      const bi = op.ordered!.findIndex((x) => eq(x, b));
      const av = ai < 0 ? Number.MAX_SAFE_INTEGER : ai;
      const bv = bi < 0 ? Number.MAX_SAFE_INTEGER : bi;
      return av - bv;
    });
  }
  return out;
};
