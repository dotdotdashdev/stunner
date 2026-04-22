// Helpers for pulling typed values out of `UsdValue` unions. The schema
// bridges deal in concrete numbers / strings / arrays; this module concentrates
// the discriminated-union plumbing so individual translators can stay focused.

import type {
  ComposedProperty,
  ComposedPrim,
} from '../compose/PrimIndex';
import type { Stage } from '../Stage';
import type { UsdAssetPath, UsdValue } from '../model';

const NUMERIC_TYPES = new Set([
  'uchar', 'int', 'uint', 'int64', 'uint64',
  'half', 'float', 'double', 'timecode',
]);

export const asNumber = (v: UsdValue | undefined): number | undefined => {
  if (!v) return undefined;
  if (NUMERIC_TYPES.has(v.type)) return (v as { value: number }).value;
  if (v.type === 'bool') return (v as { value: boolean }).value ? 1 : 0;
  return undefined;
};

export const asBool = (v: UsdValue | undefined): boolean | undefined => {
  if (!v) return undefined;
  if (v.type === 'bool') return (v as { value: boolean }).value;
  if (NUMERIC_TYPES.has(v.type)) return (v as { value: number }).value !== 0;
  return undefined;
};

export const asString = (v: UsdValue | undefined): string | undefined => {
  if (!v) return undefined;
  if (v.type === 'string' || v.type === 'token') return (v as { value: string }).value;
  if (v.type === 'asset') return (v as { value: UsdAssetPath }).value.authored;
  return undefined;
};

export const asAssetPath = (v: UsdValue | undefined): UsdAssetPath | undefined => {
  if (!v || v.type !== 'asset') return undefined;
  return (v as { value: UsdAssetPath }).value;
};

export const asTuple = (v: UsdValue | undefined): Float64Array | undefined => {
  if (!v) return undefined;
  const val = (v as { value?: unknown }).value;
  if (val instanceof Float64Array) return val;
  return undefined;
};

export const asVec3 = (v: UsdValue | undefined): [number, number, number] | undefined => {
  const t = asTuple(v);
  if (!t || t.length < 3) return undefined;
  return [t[0]!, t[1]!, t[2]!];
};

export const asVec4 = (v: UsdValue | undefined): [number, number, number, number] | undefined => {
  const t = asTuple(v);
  if (!t || t.length < 4) return undefined;
  return [t[0]!, t[1]!, t[2]!, t[3]!];
};

/** Convert any USD numeric/array value to a plain `Float32Array`. */
export const asFloat32Array = (v: UsdValue | undefined): Float32Array | undefined => {
  if (!v) return undefined;
  const val = (v as { value: unknown }).value;
  if (val instanceof Float32Array) return val;
  if (val instanceof Float64Array) {
    const out = new Float32Array(val.length);
    for (let i = 0; i < val.length; i += 1) out[i] = val[i]!;
    return out;
  }
  if (val instanceof Int32Array || val instanceof Uint32Array || val instanceof Uint8Array) {
    const out = new Float32Array(val.length);
    for (let i = 0; i < val.length; i += 1) out[i] = val[i]!;
    return out;
  }
  return undefined;
};

/** Convert any integer-typed array to `Uint32Array` (lossy for u64). */
export const asUint32Array = (v: UsdValue | undefined): Uint32Array | undefined => {
  if (!v) return undefined;
  const val = (v as { value: unknown }).value;
  if (val instanceof Uint32Array) return val;
  if (val instanceof Int32Array) return new Uint32Array(val.buffer, val.byteOffset, val.length);
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) {
    const out = new Uint32Array(val.length);
    for (let i = 0; i < val.length; i += 1) out[i] = Number(val[i]);
    return out;
  }
  if (val instanceof Float32Array || val instanceof Float64Array || val instanceof Uint8Array) {
    const out = new Uint32Array(val.length);
    for (let i = 0; i < val.length; i += 1) out[i] = val[i]! >>> 0;
    return out;
  }
  return undefined;
};

export const asStringArray = (v: UsdValue | undefined): string[] | undefined => {
  if (!v) return undefined;
  if (v.type === 'string[]' || v.type === 'token[]') return (v as { value: string[] }).value;
  return undefined;
};

/**
 * Resolve a single-attribute scalar value with optional time. Honours layer
 * offsets via the Stage's `ValueResolver`.
 */
export const getAttr = (
  stage: Stage,
  prim: ComposedPrim,
  name: string,
  time?: number,
): UsdValue | undefined => {
  const a = prim.properties.get(name);
  if (!a || a.kind !== 'attribute') return undefined;
  return stage.resolveAttribute(prim.path, name, time);
};

/** Read primvar metadata: `interpolation` (default `'constant'`) + `elementSize`. */
export const getPrimvarMeta = (prop: ComposedProperty): {
  interpolation: 'constant' | 'uniform' | 'varying' | 'vertex' | 'faceVarying';
  elementSize: number;
} => {
  let interpolation: 'constant' | 'uniform' | 'varying' | 'vertex' | 'faceVarying' = 'constant';
  let elementSize = 1;
  for (const op of prop.opinions) {
    const meta = (op.spec as { metadata?: Record<string, UsdValue> }).metadata;
    if (!meta) continue;
    const interpVal = meta.interpolation;
    if (interpVal && interpVal.type === 'token') {
      const v = (interpVal as { value: string }).value;
      if (v === 'constant' || v === 'uniform' || v === 'varying' || v === 'vertex' || v === 'faceVarying') {
        interpolation = v;
        break;
      }
    }
    const sz = meta.elementSize;
    if (sz) {
      const n = asNumber(sz);
      if (n !== undefined) elementSize = n;
    }
  }
  return { interpolation, elementSize };
};

/** Lookup a primvar (possibly with `:indices`). Both halves are optional. */
export const getPrimvar = (
  prim: ComposedPrim,
  name: string,
): { values?: ComposedProperty; indices?: ComposedProperty } => {
  const values = prim.properties.get(name) ?? prim.properties.get(`primvars:${name}`);
  const indices = prim.properties.get(`${name}:indices`) ?? prim.properties.get(`primvars:${name}:indices`);
  return { values, indices };
};
