// USDC value decoder — see spec §16.3.9 and §16.3.10.
//
// Given a parsed `CrateFile` and a `ValueRep`, produces a `UsdValue`. Most
// numeric scalars and arrays are handled here; complex types (TimeSamples,
// ListOps, References, Dictionary) are decoded via dedicated helpers but
// produce the same `UsdValue` discriminated union.

import {
  type AttributeSpec,
  type LayerSpec,
  type PrimSpec,
  type PrimSpecifier,
  type PropertySpec,
  type RelationshipSpec,
  type UsdArray,
  type UsdAssetPath,
  type UsdLayerOffset,
  type UsdListOp,
  type UsdReference,
  type UsdValue,
  type VariantSetSpec,
  type VariantSpec,
} from '../model';
import { BinaryReader } from './BinaryReader';
import {
  fieldSetGroup,
  type CrateFile,
  type CrateSpec,
} from './Crate';
import { decodeCompressedIntArray } from './CompressedInts';
import { decodeValueRep, ValueTypeId, type ValueRep } from './ValueRep';

type UsdArrayType = UsdArray['type'];

// Spec form ids per §16.3.8.4.6.
const FORM_ATTRIBUTE = 1;
const FORM_PRIM = 6;
const FORM_LAYER = 7;
const FORM_RELATIONSHIP = 8;
const FORM_VARIANT = 10;
const FORM_VARIANT_SET = 11;
void FORM_ATTRIBUTE;

// -- Half precision helper ----------------------------------------------------

const halfToFloat = (h: number): number => {
  const sign = (h >> 15) & 0x1;
  const exp = (h >> 10) & 0x1F;
  const mant = h & 0x3FF;
  if (exp === 0) {
    if (mant === 0) return sign ? -0 : 0;
    const f = (mant / 1024) * (2 ** -14);
    return sign ? -f : f;
  }
  if (exp === 31) {
    if (mant === 0) return sign ? -Infinity : Infinity;
    return NaN;
  }
  const f = (1 + mant / 1024) * (2 ** (exp - 15));
  return sign ? -f : f;
};

// -- Inlined reads ------------------------------------------------------------

const inlinedAsI32 = (rep: ValueRep): number => {
  // Inlined values store their data in the low 4 bytes; for signed integers
  // we sign-extend.
  const v = rep.payload | 0;
  return v;
};

const inlinedAsU32 = (rep: ValueRep): number => rep.payload >>> 0;

// -- Public decoder -----------------------------------------------------------

export const decodeValueByRep = (file: CrateFile, rep: ValueRep): UsdValue | undefined => {
  const t = rep.typeId;
  if (rep.isInlined) {
    return decodeInlined(file, rep);
  }
  if (rep.isArray) {
    return decodeArray(file, rep);
  }
  return decodeNonArray(file, rep, t);
};

const decodeInlined = (file: CrateFile, rep: ValueRep): UsdValue | undefined => {
  switch (rep.typeId) {
    case ValueTypeId.Bool:
      return { type: 'bool', value: inlinedAsU32(rep) !== 0 };
    case ValueTypeId.Uchar:
      return { type: 'uchar', value: inlinedAsU32(rep) & 0xFF };
    case ValueTypeId.Int:
      return { type: 'int', value: inlinedAsI32(rep) };
    case ValueTypeId.Uint:
      return { type: 'uint', value: inlinedAsU32(rep) };
    case ValueTypeId.Int64:
      return { type: 'int64', value: inlinedAsI32(rep) };
    case ValueTypeId.Uint64:
      return { type: 'uint64', value: inlinedAsU32(rep) };
    case ValueTypeId.Half: {
      // Inlined half stores the raw 16 bits in the low 2 bytes.
      const h = rep.payload & 0xFFFF;
      return { type: 'half', value: halfToFloat(h) };
    }
    case ValueTypeId.Float: {
      const buf = new ArrayBuffer(4);
      new DataView(buf).setUint32(0, rep.payload >>> 0, true);
      return { type: 'float', value: new DataView(buf).getFloat32(0, true) };
    }
    case ValueTypeId.Double: {
      // Inlined double is encoded as a float (per spec) when it fits; we
      // up-cast.
      const buf = new ArrayBuffer(4);
      new DataView(buf).setUint32(0, rep.payload >>> 0, true);
      return { type: 'double', value: new DataView(buf).getFloat32(0, true) };
    }
    case ValueTypeId.TimeCode: {
      const buf = new ArrayBuffer(4);
      new DataView(buf).setUint32(0, rep.payload >>> 0, true);
      return { type: 'timecode', value: new DataView(buf).getFloat32(0, true) };
    }
    case ValueTypeId.String:
      return { type: 'string', value: file.strings[inlinedAsU32(rep)] ?? '' };
    case ValueTypeId.Token:
      return { type: 'token', value: file.tokens[inlinedAsU32(rep)] ?? '' };
    case ValueTypeId.Asset: {
      const ap: UsdAssetPath = { authored: file.tokens[inlinedAsU32(rep)] ?? '', resolved: null };
      return { type: 'asset', value: ap };
    }
    case ValueTypeId.Variability:
      return { type: 'token', value: inlinedAsI32(rep) === 1 ? 'uniform' : 'varying' };
    case ValueTypeId.Specifier: {
      const v = inlinedAsI32(rep);
      const name = v === 0 ? 'def' : v === 1 ? 'over' : v === 2 ? 'class' : 'def';
      return { type: 'token', value: name };
    }
    case ValueTypeId.Permission: {
      const v = inlinedAsI32(rep);
      return { type: 'token', value: v === 0 ? 'public' : 'private' };
    }
    case ValueTypeId.ValueBlock:
      return undefined;
    case ValueTypeId.Dictionary:
      // Empty dictionary inlined as zero payload.
      return { type: 'dictionary', entries: {} };
    // Vec2/Matrix2-3 inlined small-int encodings — we decode as zeros if payload is zero,
    // otherwise as int8 packed.
    case ValueTypeId.Float2:
    case ValueTypeId.Half2:
    case ValueTypeId.Int2:
    case ValueTypeId.Double2: {
      const a = (rep.payload & 0xFF) << 24 >> 24;
      const b = ((rep.payload >> 8) & 0xFF) << 24 >> 24;
      return { type: typeIdToTuple(rep.typeId), value: Float64Array.of(a, b) };
    }
    case ValueTypeId.Float3:
    case ValueTypeId.Half3:
    case ValueTypeId.Int3:
    case ValueTypeId.Double3: {
      const a = (rep.payload & 0xFF) << 24 >> 24;
      const b = ((rep.payload >> 8) & 0xFF) << 24 >> 24;
      const c = ((rep.payload >> 16) & 0xFF) << 24 >> 24;
      return { type: typeIdToTuple(rep.typeId), value: Float64Array.of(a, b, c) };
    }
    case ValueTypeId.Float4:
    case ValueTypeId.Half4:
    case ValueTypeId.Int4:
    case ValueTypeId.Double4:
    case ValueTypeId.Quatf:
    case ValueTypeId.Quatd:
    case ValueTypeId.Quath: {
      const a = (rep.payload & 0xFF) << 24 >> 24;
      const b = ((rep.payload >> 8) & 0xFF) << 24 >> 24;
      const c = ((rep.payload >> 16) & 0xFF) << 24 >> 24;
      const d = ((rep.payload >> 24) & 0xFF) << 24 >> 24;
      return { type: typeIdToTuple(rep.typeId), value: Float64Array.of(a, b, c, d) };
    }
    case ValueTypeId.Matrix2d:
    case ValueTypeId.Matrix3d:
    case ValueTypeId.Matrix4d: {
      // Inlined matrices are diagonal with int8 lanes (see §16.3.9.1).
      const dim = rep.typeId === ValueTypeId.Matrix2d ? 2 : rep.typeId === ValueTypeId.Matrix3d ? 3 : 4;
      const out = new Float64Array(dim * dim);
      for (let i = 0; i < dim; i += 1) {
        const v = ((rep.payload >> (i * 8)) & 0xFF) << 24 >> 24;
        out[i * dim + i] = v;
      }
      return { type: typeIdToTuple(rep.typeId), value: out };
    }
    default:
      return undefined;
  }
};

const typeIdToTuple = (id: number): never => {
  // Map the value-type id to our `UsdTuple.type` literal.
  switch (id) {
    case ValueTypeId.Float2: return 'float2' as never;
    case ValueTypeId.Half2: return 'half2' as never;
    case ValueTypeId.Int2: return 'int2' as never;
    case ValueTypeId.Double2: return 'double2' as never;
    case ValueTypeId.Float3: return 'float3' as never;
    case ValueTypeId.Half3: return 'half3' as never;
    case ValueTypeId.Int3: return 'int3' as never;
    case ValueTypeId.Double3: return 'double3' as never;
    case ValueTypeId.Float4: return 'float4' as never;
    case ValueTypeId.Half4: return 'half4' as never;
    case ValueTypeId.Int4: return 'int4' as never;
    case ValueTypeId.Double4: return 'double4' as never;
    case ValueTypeId.Quatf: return 'quatf' as never;
    case ValueTypeId.Quatd: return 'quatd' as never;
    case ValueTypeId.Quath: return 'quath' as never;
    case ValueTypeId.Matrix2d: return 'matrix2d' as never;
    case ValueTypeId.Matrix3d: return 'matrix3d' as never;
    case ValueTypeId.Matrix4d: return 'matrix4d' as never;
    default: return 'double' as never;
  }
};

// -- Non-array offset values --------------------------------------------------

const decodeNonArray = (file: CrateFile, rep: ValueRep, typeId: number): UsdValue | undefined => {
  // Most non-array, non-inlined values are stored at `payload` as a byte
  // offset into the source.
  switch (typeId) {
    case ValueTypeId.Bool:
    case ValueTypeId.Uchar:
    case ValueTypeId.Int:
    case ValueTypeId.Uint:
    case ValueTypeId.Int64:
    case ValueTypeId.Uint64:
    case ValueTypeId.Half:
    case ValueTypeId.Float:
    case ValueTypeId.Double:
    case ValueTypeId.TimeCode:
      return decodeScalarAt(file, rep.payload, typeId);

    case ValueTypeId.Matrix2d:
    case ValueTypeId.Matrix3d:
    case ValueTypeId.Matrix4d:
    case ValueTypeId.Quatd:
    case ValueTypeId.Quatf:
    case ValueTypeId.Quath:
    case ValueTypeId.Double2:
    case ValueTypeId.Float2:
    case ValueTypeId.Half2:
    case ValueTypeId.Int2:
    case ValueTypeId.Double3:
    case ValueTypeId.Float3:
    case ValueTypeId.Half3:
    case ValueTypeId.Int3:
    case ValueTypeId.Double4:
    case ValueTypeId.Float4:
    case ValueTypeId.Half4:
    case ValueTypeId.Int4:
      return decodeTupleAt(file, rep.payload, typeId);

    case ValueTypeId.String:
      return { type: 'string', value: file.strings[rep.payload] ?? '' };
    case ValueTypeId.Token:
      return { type: 'token', value: file.tokens[rep.payload] ?? '' };
    case ValueTypeId.Asset: {
      const ap: UsdAssetPath = { authored: file.strings[rep.payload] ?? '', resolved: null };
      return { type: 'asset', value: ap };
    }

    case ValueTypeId.TokenVector: {
      const tokenIdxs = readU32VectorAt(file, rep.payload);
      return { type: 'token[]', value: tokenIdxs.map((i) => file.tokens[i] ?? '') };
    }
    case ValueTypeId.StringVector: {
      const strIdxs = readU32VectorAt(file, rep.payload);
      return { type: 'string[]', value: strIdxs.map((i) => file.strings[i] ?? '') };
    }
    case ValueTypeId.PathVector: {
      const idxs = readU32VectorAt(file, rep.payload);
      return { type: 'token[]', value: idxs.map((i) => file.paths[i]?.path ?? '') };
    }
    case ValueTypeId.DoubleVector: {
      const r = new BinaryReader(file.source, rep.payload);
      const n = r.u64();
      const out = new Float64Array(n);
      for (let i = 0; i < n; i += 1) out[i] = r.f64();
      return { type: 'double[]', value: out };
    }
    case ValueTypeId.LayerOffsetVector: {
      // Stored as { u64 count, then count × {f64 offset, f64 scale} }. We
      // surface as a flat double[] of [offset, scale, ...] to keep the value
      // space closed under our type system.
      const r = new BinaryReader(file.source, rep.payload);
      const n = r.u64();
      const out = new Float64Array(n * 2);
      for (let i = 0; i < n; i += 1) {
        out[i * 2] = r.f64();
        out[i * 2 + 1] = r.f64();
      }
      return { type: 'double[]', value: out };
    }
    case ValueTypeId.Variability:
      return { type: 'token', value: 'varying' };

    case ValueTypeId.Dictionary:
      // Dictionary encoding has varied across crate versions and is not
      // critical for Phase A scene structure. Skip safely and surface as
      // empty so callers (metadata) just see no entries.
      try {
        return readDictionaryAt(file, rep.payload);
      } catch {
        return { type: 'dictionary', entries: {} };
      }

    case ValueTypeId.TokenListOp:
      return wrapListOp(decodeListOpAt(file, rep.payload, 'tokenIndex'));
    case ValueTypeId.StringListOp:
      return wrapListOp(decodeListOpAt(file, rep.payload, 'stringIndex'));
    case ValueTypeId.PathListOp:
      return wrapListOp(decodeListOpAt(file, rep.payload, 'pathIndex'));
    case ValueTypeId.IntListOp:
    case ValueTypeId.Int64ListOp:
    case ValueTypeId.UIntListOp:
    case ValueTypeId.UInt64ListOp:
      return wrapListOp(decodeListOpAt(file, rep.payload, 'intLike'));
    case ValueTypeId.ReferenceListOp:
    case ValueTypeId.PayloadListOp:
      return undefined; // handled by caller via decodeReferenceListOp directly

    case ValueTypeId.VariantSelectionMap: {
      const r = new BinaryReader(file.source, rep.payload);
      const n = r.u64();
      const entries: Record<string, UsdValue> = {};
      for (let i = 0; i < n; i += 1) {
        const k = file.strings[r.u32()] ?? '';
        const v = file.strings[r.u32()] ?? '';
        entries[k] = { type: 'string', value: v };
      }
      return { type: 'dictionary', entries };
    }

    case ValueTypeId.TimeSamples:
      // Decoded by the spec translator (it needs the attribute typeName context).
      return undefined;

    default:
      return undefined;
  }
};

// -- Arrays -------------------------------------------------------------------

const decodeArray = (file: CrateFile, rep: ValueRep): UsdValue | undefined => {
  if (rep.payload === 0) return emptyArrayForType(rep.typeId);
  const r = new BinaryReader(file.source, rep.payload);
  const count = r.u64();
  if (count === 0) return emptyArrayForType(rep.typeId);

  const compressed = rep.isCompressed;
  switch (rep.typeId) {
    case ValueTypeId.Bool: {
      const data = new Uint8Array(count);
      for (let i = 0; i < count; i += 1) data[i] = r.u8At();
      return { type: 'bool[]', value: data };
    }
    case ValueTypeId.Uchar: {
      const data = r.readBytes(count);
      return { type: 'uchar[]', value: data };
    }
    case ValueTypeId.Int: {
      if (compressed) {
        const compSize = r.u64();
        const blob = r.bytes(compSize);
        const arr = decodeCompressedIntArray(blob, count, 'i32');
        return { type: 'int[]', value: Int32Array.from(arr) };
      }
      const out = new Int32Array(count);
      for (let i = 0; i < count; i += 1) out[i] = r.i32();
      return { type: 'int[]', value: out };
    }
    case ValueTypeId.Uint: {
      if (compressed) {
        const compSize = r.u64();
        const blob = r.bytes(compSize);
        const arr = decodeCompressedIntArray(blob, count, 'i32');
        return { type: 'uint[]', value: Uint32Array.from(arr.map((v) => v >>> 0)) };
      }
      const out = new Uint32Array(count);
      for (let i = 0; i < count; i += 1) out[i] = r.u32();
      return { type: 'uint[]', value: out };
    }
    case ValueTypeId.Int64:
    case ValueTypeId.Uint64: {
      if (compressed) {
        const compSize = r.u64();
        const blob = r.bytes(compSize);
        const arr = decodeCompressedIntArray(blob, count, 'i64');
        if (rep.typeId === ValueTypeId.Int64) {
          const out = new BigInt64Array(count);
          for (let i = 0; i < count; i += 1) out[i] = BigInt(arr[i]!);
          return { type: 'int64[]', value: out };
        }
        const out = new BigUint64Array(count);
        for (let i = 0; i < count; i += 1) out[i] = BigInt(arr[i]!);
        return { type: 'uint64[]', value: out };
      }
      if (rep.typeId === ValueTypeId.Int64) {
        const out = new BigInt64Array(count);
        for (let i = 0; i < count; i += 1) out[i] = r.i64Big();
        return { type: 'int64[]', value: out };
      }
      const out = new BigUint64Array(count);
      for (let i = 0; i < count; i += 1) out[i] = r.u64Big();
      return { type: 'uint64[]', value: out };
    }
    case ValueTypeId.Half: {
      const out = new Float32Array(count);
      if (compressed) {
        return decodeCompressedFloatArrayAs(r, count, 'half[]');
      }
      for (let i = 0; i < count; i += 1) out[i] = halfToFloat(r.u16());
      return { type: 'half[]', value: out };
    }
    case ValueTypeId.Float: {
      if (compressed) {
        return decodeCompressedFloatArrayAs(r, count, 'float[]');
      }
      const out = new Float32Array(count);
      for (let i = 0; i < count; i += 1) out[i] = r.f32();
      return { type: 'float[]', value: out };
    }
    case ValueTypeId.Double:
    case ValueTypeId.TimeCode: {
      if (compressed) {
        return decodeCompressedFloatArrayAs(r, count, rep.typeId === ValueTypeId.TimeCode ? 'timecode[]' : 'double[]');
      }
      const out = new Float64Array(count);
      for (let i = 0; i < count; i += 1) out[i] = r.f64();
      return {
        type: rep.typeId === ValueTypeId.TimeCode ? 'timecode[]' : 'double[]',
        value: out,
      };
    }
    case ValueTypeId.String: {
      const out: string[] = new Array(count);
      for (let i = 0; i < count; i += 1) out[i] = file.strings[r.u32()] ?? '';
      return { type: 'string[]', value: out };
    }
    case ValueTypeId.Token: {
      const out: string[] = new Array(count);
      for (let i = 0; i < count; i += 1) out[i] = file.tokens[r.u32()] ?? '';
      return { type: 'token[]', value: out };
    }
    case ValueTypeId.Asset: {
      const out: UsdAssetPath[] = new Array(count);
      for (let i = 0; i < count; i += 1) {
        out[i] = { authored: file.strings[r.u32()] ?? '', resolved: null };
      }
      return { type: 'asset[]', value: out };
    }
    // Vector / matrix / quat arrays are stored uncompressed contiguously.
    case ValueTypeId.Matrix2d: return readMatrixArray(r, count, 4, 'matrix2d[]');
    case ValueTypeId.Matrix3d: return readMatrixArray(r, count, 9, 'matrix3d[]');
    case ValueTypeId.Matrix4d: return readMatrixArray(r, count, 16, 'matrix4d[]');
    case ValueTypeId.Quatd:    return readDoubleTupleArray(r, count, 4, 'quatd[]');
    case ValueTypeId.Quatf:    return readFloatTupleArray(r, count, 4, 'quatf[]');
    case ValueTypeId.Quath:    return readHalfTupleArray(r, count, 4, 'quath[]');
    case ValueTypeId.Double2:  return readDoubleTupleArray(r, count, 2, 'double2[]');
    case ValueTypeId.Float2:   return readFloatTupleArray(r, count, 2, 'float2[]');
    case ValueTypeId.Half2:    return readHalfTupleArray(r, count, 2, 'half2[]');
    case ValueTypeId.Int2:     return readIntTupleArray(r, count, 2, 'int2[]');
    case ValueTypeId.Double3:  return readDoubleTupleArray(r, count, 3, 'double3[]');
    case ValueTypeId.Float3:   return readFloatTupleArray(r, count, 3, 'float3[]');
    case ValueTypeId.Half3:    return readHalfTupleArray(r, count, 3, 'half3[]');
    case ValueTypeId.Int3:     return readIntTupleArray(r, count, 3, 'int3[]');
    case ValueTypeId.Double4:  return readDoubleTupleArray(r, count, 4, 'double4[]');
    case ValueTypeId.Float4:   return readFloatTupleArray(r, count, 4, 'float4[]');
    case ValueTypeId.Half4:    return readHalfTupleArray(r, count, 4, 'half4[]');
    case ValueTypeId.Int4:     return readIntTupleArray(r, count, 4, 'int4[]');
    default:
      return undefined;
  }
};

const decodeCompressedFloatArrayAs = (
  r: BinaryReader,
  count: number,
  asType: 'half[]' | 'float[]' | 'double[]' | 'timecode[]',
): UsdValue => {
  // Spec §16.3.7.2: compressed scalar float arrays start with a 1-byte scheme
  // marker: 'i' = compressed integer array (each int → cast to float),
  // 't' = lookup table.
  const marker = r.u8At();
  if (marker === 'i'.charCodeAt(0)) {
    const compSize = r.u64();
    const blob = r.bytes(compSize);
    const ints = decodeCompressedIntArray(blob, count, 'i32');
    return floatArrayFrom(asType, ints);
  }
  if (marker === 't'.charCodeAt(0)) {
    const lutCount = r.u32();
    const lut: number[] = new Array(lutCount);
    if (asType === 'half[]') {
      for (let i = 0; i < lutCount; i += 1) lut[i] = halfToFloat(r.u16());
    } else if (asType === 'float[]') {
      for (let i = 0; i < lutCount; i += 1) lut[i] = r.f32();
    } else {
      for (let i = 0; i < lutCount; i += 1) lut[i] = r.f64();
    }
    const compSize = r.u64();
    const blob = r.bytes(compSize);
    const idxs = decodeCompressedIntArray(blob, count, 'i32');
    const vals = idxs.map((i) => lut[i] ?? 0);
    return floatArrayFrom(asType, vals);
  }
  throw new Error(`unknown compressed float array marker '${String.fromCharCode(marker)}'`);
};

const floatArrayFrom = (
  asType: 'half[]' | 'float[]' | 'double[]' | 'timecode[]',
  vals: ArrayLike<number>,
): UsdValue => {
  if (asType === 'half[]') return { type: 'half[]', value: Float32Array.from(vals as number[]) };
  if (asType === 'float[]') return { type: 'float[]', value: Float32Array.from(vals as number[]) };
  if (asType === 'double[]') return { type: 'double[]', value: Float64Array.from(vals as number[]) };
  return { type: 'timecode[]', value: Float64Array.from(vals as number[]) };
};

const readMatrixArray = (
  r: BinaryReader,
  count: number,
  stride: number,
  type: 'matrix2d[]' | 'matrix3d[]' | 'matrix4d[]',
): UsdValue => {
  const out = new Float64Array(count * stride);
  for (let i = 0; i < out.length; i += 1) out[i] = r.f64();
  return { type, value: out } as UsdValue;
};
const readDoubleTupleArray = (r: BinaryReader, count: number, stride: number, type: UsdArrayType): UsdValue => {
  const out = new Float64Array(count * stride);
  for (let i = 0; i < out.length; i += 1) out[i] = r.f64();
  return { type, value: out } as UsdValue;
};
const readFloatTupleArray = (r: BinaryReader, count: number, stride: number, type: UsdArrayType): UsdValue => {
  const out = new Float64Array(count * stride);
  for (let i = 0; i < out.length; i += 1) out[i] = r.f32();
  return { type, value: out } as UsdValue;
};
const readHalfTupleArray = (r: BinaryReader, count: number, stride: number, type: UsdArrayType): UsdValue => {
  const out = new Float64Array(count * stride);
  for (let i = 0; i < out.length; i += 1) out[i] = halfToFloat(r.u16());
  return { type, value: out } as UsdValue;
};
const readIntTupleArray = (r: BinaryReader, count: number, stride: number, type: UsdArrayType): UsdValue => {
  const out = new Float64Array(count * stride);
  for (let i = 0; i < out.length; i += 1) out[i] = r.i32();
  return { type, value: out } as UsdValue;
};

const emptyArrayForType = (typeId: number): UsdValue | undefined => {
  switch (typeId) {
    case ValueTypeId.Bool: return { type: 'bool[]', value: new Uint8Array(0) };
    case ValueTypeId.Uchar: return { type: 'uchar[]', value: new Uint8Array(0) };
    case ValueTypeId.Int: return { type: 'int[]', value: new Int32Array(0) };
    case ValueTypeId.Uint: return { type: 'uint[]', value: new Uint32Array(0) };
    case ValueTypeId.Int64: return { type: 'int64[]', value: new BigInt64Array(0) };
    case ValueTypeId.Uint64: return { type: 'uint64[]', value: new BigUint64Array(0) };
    case ValueTypeId.Half: case ValueTypeId.Float:
      return { type: typeId === ValueTypeId.Half ? 'half[]' : 'float[]', value: new Float32Array(0) };
    case ValueTypeId.Double: case ValueTypeId.TimeCode:
      return { type: typeId === ValueTypeId.TimeCode ? 'timecode[]' : 'double[]', value: new Float64Array(0) };
    case ValueTypeId.String: return { type: 'string[]', value: [] };
    case ValueTypeId.Token: return { type: 'token[]', value: [] };
    case ValueTypeId.Asset: return { type: 'asset[]', value: [] };
    default: return undefined;
  }
};

// -- Scalars at offset --------------------------------------------------------

const decodeScalarAt = (file: CrateFile, off: number, typeId: number): UsdValue | undefined => {
  const r = new BinaryReader(file.source, off);
  switch (typeId) {
    case ValueTypeId.Bool: return { type: 'bool', value: r.u8At() !== 0 };
    case ValueTypeId.Uchar: return { type: 'uchar', value: r.u8At() };
    case ValueTypeId.Int: return { type: 'int', value: r.i32() };
    case ValueTypeId.Uint: return { type: 'uint', value: r.u32() };
    case ValueTypeId.Int64: return { type: 'int64', value: r.i64() };
    case ValueTypeId.Uint64: return { type: 'uint64', value: r.u64() };
    case ValueTypeId.Half: return { type: 'half', value: halfToFloat(r.u16()) };
    case ValueTypeId.Float: return { type: 'float', value: r.f32() };
    case ValueTypeId.Double: return { type: 'double', value: r.f64() };
    case ValueTypeId.TimeCode: return { type: 'timecode', value: r.f64() };
    default: return undefined;
  }
};

const decodeTupleAt = (file: CrateFile, off: number, typeId: number): UsdValue | undefined => {
  const r = new BinaryReader(file.source, off);
  switch (typeId) {
    case ValueTypeId.Matrix2d: return { type: 'matrix2d', value: readDoubles(r, 4) };
    case ValueTypeId.Matrix3d: return { type: 'matrix3d', value: readDoubles(r, 9) };
    case ValueTypeId.Matrix4d: return { type: 'matrix4d', value: readDoubles(r, 16) };
    case ValueTypeId.Quatd: return { type: 'quatd', value: readDoubles(r, 4) };
    case ValueTypeId.Quatf: return { type: 'quatf', value: readFloats(r, 4) };
    case ValueTypeId.Quath: return { type: 'quath', value: readHalves(r, 4) };
    case ValueTypeId.Double2: return { type: 'double2', value: readDoubles(r, 2) };
    case ValueTypeId.Float2: return { type: 'float2', value: readFloats(r, 2) };
    case ValueTypeId.Half2: return { type: 'half2', value: readHalves(r, 2) };
    case ValueTypeId.Int2: return { type: 'int2', value: readInts(r, 2) };
    case ValueTypeId.Double3: return { type: 'double3', value: readDoubles(r, 3) };
    case ValueTypeId.Float3: return { type: 'float3', value: readFloats(r, 3) };
    case ValueTypeId.Half3: return { type: 'half3', value: readHalves(r, 3) };
    case ValueTypeId.Int3: return { type: 'int3', value: readInts(r, 3) };
    case ValueTypeId.Double4: return { type: 'double4', value: readDoubles(r, 4) };
    case ValueTypeId.Float4: return { type: 'float4', value: readFloats(r, 4) };
    case ValueTypeId.Half4: return { type: 'half4', value: readHalves(r, 4) };
    case ValueTypeId.Int4: return { type: 'int4', value: readInts(r, 4) };
    default: return undefined;
  }
};

const readDoubles = (r: BinaryReader, n: number): Float64Array => {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) out[i] = r.f64();
  return out;
};
const readFloats = (r: BinaryReader, n: number): Float64Array => {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) out[i] = r.f32();
  return out;
};
const readHalves = (r: BinaryReader, n: number): Float64Array => {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) out[i] = halfToFloat(r.u16());
  return out;
};
const readInts = (r: BinaryReader, n: number): Float64Array => {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) out[i] = r.i32();
  return out;
};

// -- Vectors of u32 indices ---------------------------------------------------

const readU32VectorAt = (file: CrateFile, off: number): number[] => {
  const r = new BinaryReader(file.source, off);
  const n = r.u64();
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i += 1) out[i] = r.u32();
  return out;
};

// -- Dictionary at offset (§16.3.10.19) --------------------------------------

const readDictionaryAt = (file: CrateFile, off: number): UsdValue => {
  const r = new BinaryReader(file.source, off);
  const n = r.u64();
  const entries: Record<string, UsdValue> = {};
  for (let i = 0; i < n; i += 1) {
    const tokenIdx = r.u32();
    const key = file.tokens[tokenIdx] ?? '';
    // The 64-bit offset that follows is relative to its own position in the
    // file (OpenUSD `_UnpackDictionary`). Compute the absolute target.
    const offsetFilePos = off + r.pos;
    const valueOffsetSigned = r.i64();
    const targetOffset = offsetFilePos + valueOffsetSigned;
    const vr = new BinaryReader(file.source, targetOffset);
    const rep = decodeValueRep(vr.u64Big());
    const v = decodeValueByRep(file, rep);
    if (v !== undefined) entries[key] = v;
  }
  return { type: 'dictionary', entries };
};

// -- ListOps (§16.3.10.25) ----------------------------------------------------

type ListOpKind = 'tokenIndex' | 'stringIndex' | 'pathIndex' | 'intLike';

type RawListOp = {
  isExplicit: boolean;
  explicit?: number[];
  added?: number[];
  prepended?: number[];
  appended?: number[];
  deleted?: number[];
  ordered?: number[];
};

const decodeListOpAt = (file: CrateFile, off: number, kind: ListOpKind): RawListOp => {
  const r = new BinaryReader(file.source, off);
  const flags = r.u8At();
  const out: RawListOp = { isExplicit: (flags & 0x1) !== 0 };
  const readOne = (): number[] => {
    const n = r.u64();
    const items: number[] = new Array(n);
    if (kind === 'intLike') {
      for (let i = 0; i < n; i += 1) items[i] = r.i32();
    } else {
      for (let i = 0; i < n; i += 1) items[i] = r.u32();
    }
    return items;
  };
  if (flags & 0x2) out.explicit = readOne();
  if (flags & 0x4) out.added = readOne();
  if (flags & 0x20) out.prepended = readOne();
  if (flags & 0x40) out.appended = readOne();
  if (flags & 0x8) out.deleted = readOne();
  if (flags & 0x10) out.ordered = readOne();
  return out;
};

const wrapListOp = (_raw: RawListOp): UsdValue => {
  // For the generic decoder path (used via dictionary entries / metadata), we
  // surface list ops as an empty dictionary placeholder. The crate spec
  // translator below decodes them directly into typed `UsdListOp<T>` instances.
  return { type: 'dictionary', entries: {} };
};

// -- High-level: CrateFile → LayerSpec ---------------------------------------

export const cratFileToLayerSpec = (
  file: CrateFile,
  identifier = '',
): LayerSpec => {
  // Build a quick path → spec lookup.
  const specByPath = new Map<number, CrateSpec>();
  for (const s of file.specs) specByPath.set(s.pathIndex, s);

  // Find the pseudo-root's layer spec (form == 8). Its fields contain layer
  // metadata (defaultPrim, subLayers, …).
  let layerFields: ReadonlyMap<string, UsdValue> = new Map();
  for (const s of file.specs) {
    if (s.form === FORM_LAYER) {
      layerFields = collectFields(file, s);
      break;
    }
  }

  const subLayerPaths = layerFields.get('subLayers');
  const subLayers = (subLayerPaths && subLayerPaths.type === 'asset[]')
    ? subLayerPaths.value.map((a) => ({ assetPath: a.authored }))
    : undefined;

  const buildPrim = (pathIndex: number): PrimSpec | null => {
    const path = file.paths[pathIndex];
    if (!path) return null;
    const spec = specByPath.get(pathIndex);
    if (!spec) return null;
    if (spec.form !== FORM_PRIM && spec.form !== FORM_VARIANT) return null;
    const fields = collectFields(file, spec);

    const specifierVal = fields.get('specifier');
    let specifier: PrimSpecifier = 'def';
    if (specifierVal && specifierVal.type === 'token') {
      specifier = (specifierVal.value as PrimSpecifier);
    }
    const typeName = strField(fields, 'typeName') ?? '';
    const properties: PropertySpec[] = [];
    const children: PrimSpec[] = [];
    const variantSets: VariantSetSpec[] = [];

    // Iterate child paths whose parent equals this path index.
    for (let i = 0; i < file.paths.length; i += 1) {
      const c = file.paths[i]!;
      if (c.parent !== pathIndex) continue;
      if (c.isProperty) {
        const prop = buildProperty(i);
        if (prop) properties.push(prop);
      } else {
        // Variant set children are themselves prim entries with form==VariantSet.
        const childSpec = specByPath.get(i);
        if (childSpec && childSpec.form === FORM_VARIANT_SET) {
          variantSets.push(buildVariantSet(i));
        } else {
          const childPrim = buildPrim(i);
          if (childPrim) children.push(childPrim);
        }
      }
    }

    return {
      specifier,
      name: path.element,
      typeName,
      active: boolField(fields, 'active'),
      instanceable: boolField(fields, 'instanceable'),
      kind: strField(fields, 'kind'),
      purpose: strField(fields, 'purpose'),
      children,
      properties,
      variantSets,
      variantSelection: dictAsStrings(fields.get('variantSelection')),
      references: refListField(file, spec, 'references'),
      payloads: refListField(file, spec, 'payloads'),
      inherits: pathListField(file, spec, 'inheritPaths'),
      specializes: pathListField(file, spec, 'specializes'),
      primOrder: tokenListField(file, spec, 'primChildren'),
      propertyOrder: tokenListField(file, spec, 'properties'),
      metadata: Object.fromEntries(fields),
    };
  };

  const buildProperty = (pathIndex: number): PropertySpec | null => {
    const path = file.paths[pathIndex];
    if (!path) return null;
    const spec = specByPath.get(pathIndex);
    if (!spec) return null;
    const fields = collectFields(file, spec);
    const name = path.element;
    if (spec.form === FORM_RELATIONSHIP) {
      const targets = pathListField(file, spec, 'targetPaths');
      const r: RelationshipSpec = {
        kind: 'relationship',
        name,
        custom: boolField(fields, 'custom') ?? false,
        targets,
        metadata: Object.fromEntries(fields),
      };
      return r;
    }
    // Default to attribute.
    const typeName = (strField(fields, 'typeName') ?? '') as AttributeSpec['typeName'];
    const variability = (strField(fields, 'variability') ?? 'varying') as 'varying' | 'uniform';
    const defaultValue = fields.get('default');
    const attr: AttributeSpec = {
      kind: 'attribute',
      name,
      typeName,
      variability,
      custom: boolField(fields, 'custom') ?? false,
      defaultValue,
      timeSamples: timeSamplesField(file, spec, typeName),
      connections: pathListField(file, spec, 'connectionPaths'),
      metadata: Object.fromEntries(fields),
    };
    return attr;
  };

  const buildVariantSet = (pathIndex: number): VariantSetSpec => {
    const path = file.paths[pathIndex];
    const variants: VariantSpec[] = [];
    if (!path) return { name: '', variants: [] };
    for (let i = 0; i < file.paths.length; i += 1) {
      const c = file.paths[i]!;
      if (c.parent !== pathIndex) continue;
      const childSpec = specByPath.get(i);
      if (!childSpec || childSpec.form !== FORM_VARIANT) continue;
      const innerPrim = buildPrim(i);
      if (innerPrim) variants.push({ name: c.element, prim: innerPrim });
    }
    return { name: path.element, variants };
  };

  // Root prims = direct children of the absolute root path entry.
  const rootIdx = file.paths.findIndex((p) => p.parent === -1 && p.path === '/');
  const rootPrims: PrimSpec[] = [];
  if (rootIdx >= 0) {
    for (let i = 0; i < file.paths.length; i += 1) {
      if (file.paths[i]!.parent === rootIdx) {
        const p = buildPrim(i);
        if (p) rootPrims.push(p);
      }
    }
  } else {
    // Some files don't emit an explicit '/' entry; fall back to entries with parent == -1.
    for (let i = 0; i < file.paths.length; i += 1) {
      const e = file.paths[i]!;
      if (e.parent === -1 && e.path !== '/' && !e.isProperty) {
        const p = buildPrim(i);
        if (p) rootPrims.push(p);
      }
    }
  }

  return {
    identifier,
    format: 'usdc',
    subLayers,
    defaultPrim: strField(layerFields, 'defaultPrim'),
    startTimeCode: numField(layerFields, 'startTimeCode'),
    endTimeCode: numField(layerFields, 'endTimeCode'),
    timeCodesPerSecond: numField(layerFields, 'timeCodesPerSecond'),
    framesPerSecond: numField(layerFields, 'framesPerSecond'),
    upAxis: strField(layerFields, 'upAxis') as 'Y' | 'Z' | undefined,
    metersPerUnit: numField(layerFields, 'metersPerUnit'),
    customLayerData: dictField(layerFields, 'customLayerData'),
    rootPrims,
  };
};

// -- Field helpers ------------------------------------------------------------

const collectFields = (file: CrateFile, spec: CrateSpec): Map<string, UsdValue> => {
  const out = new Map<string, UsdValue>();
  for (const fIdx of fieldSetGroup(file.fieldSets, spec.fieldSetStart)) {
    const f = file.fields[fIdx];
    if (!f) continue;
    const name = file.tokens[f.tokenIndex] ?? '';
    const v = decodeValueByRep(file, f.valueRep);
    if (v !== undefined) out.set(name, v);
  }
  return out;
};

const strField = (m: ReadonlyMap<string, UsdValue>, k: string): string | undefined => {
  const v = m.get(k);
  if (!v) return undefined;
  if (v.type === 'string' || v.type === 'token') return v.value;
  return undefined;
};

const boolField = (m: ReadonlyMap<string, UsdValue>, k: string): boolean | undefined => {
  const v = m.get(k);
  if (!v || v.type !== 'bool') return undefined;
  return v.value;
};

const numField = (m: ReadonlyMap<string, UsdValue>, k: string): number | undefined => {
  const v = m.get(k);
  if (!v) return undefined;
  if (v.type === 'double' || v.type === 'float' || v.type === 'half'
    || v.type === 'int' || v.type === 'uint' || v.type === 'uchar' || v.type === 'timecode') {
    return v.value as number;
  }
  return undefined;
};

const dictField = (m: ReadonlyMap<string, UsdValue>, k: string): Record<string, UsdValue> | undefined => {
  const v = m.get(k);
  if (!v || v.type !== 'dictionary') return undefined;
  return v.entries;
};

const dictAsStrings = (v: UsdValue | undefined): Record<string, string> | undefined => {
  if (!v || v.type !== 'dictionary') return undefined;
  const out: Record<string, string> = {};
  for (const [k, vv] of Object.entries(v.entries)) {
    if (vv.type === 'string' || vv.type === 'token') out[k] = vv.value;
  }
  return out;
};

const refListField = (
  file: CrateFile,
  spec: CrateSpec,
  fieldName: string,
): UsdListOp<UsdReference> | undefined => {
  // Find the field in this spec by name.
  for (const fIdx of fieldSetGroup(file.fieldSets, spec.fieldSetStart)) {
    const f = file.fields[fIdx];
    if (!f) continue;
    if ((file.tokens[f.tokenIndex] ?? '') !== fieldName) continue;
    if (f.valueRep.typeId !== ValueTypeId.ReferenceListOp && f.valueRep.typeId !== ValueTypeId.PayloadListOp) continue;
    const r = new BinaryReader(file.source, f.valueRep.payload);
    const flags = r.u8At();
    const collected = {} as { explicit?: UsdReference[]; appended?: UsdReference[]; prepended?: UsdReference[]; deleted?: UsdReference[]; ordered?: UsdReference[] };
    const readRefs = (isPayload: boolean): UsdReference[] => {
      const n = r.u64();
      const items: UsdReference[] = new Array(n);
      for (let i = 0; i < n; i += 1) {
        const assetIdx = r.u32();
        const primIdx = r.u32();
        const offset = r.f64();
        const scale = r.f64();
        const layerOffset: UsdLayerOffset = { offset, scale };
        let customData: Record<string, UsdValue> | undefined;
        if (!isPayload) {
          // Followed by a Dictionary (per §16.3.10.21).
          const dictPos = r.pos;
          const dictReader = new BinaryReader(file.source, dictPos);
          const dn = dictReader.u64();
          // Inline the dictionary read so we keep our position synced.
          if (dn === 0) {
            customData = {};
            r.skip(8);
          } else {
            // We rewind r to dictPos+8 and read entries.
            r.skip(8);
            customData = {};
            for (let k = 0; k < dn; k += 1) {
              const tIdx = r.u32();
              const offsetPosInFile = f.valueRep.payload + r.pos;
              const offSigned = r.i64();
              const target = offsetPosInFile + offSigned;
              const vrR = new BinaryReader(file.source, target);
              const rep = decodeValueRep(vrR.u64Big());
              const dv = decodeValueByRep(file, rep);
              if (dv !== undefined) customData[file.tokens[tIdx] ?? ''] = dv;
            }
          }
        }
        items[i] = {
          assetPath: file.strings[assetIdx] ?? '',
          primPath: file.paths[primIdx]?.path ?? '',
          layerOffset,
          customData,
        };
      }
      return items;
    };
    const isPayload = f.valueRep.typeId === ValueTypeId.PayloadListOp;
    if (flags & 0x2) collected.explicit = readRefs(isPayload);
    if (flags & 0x4) (collected as { added?: UsdReference[] }).added = readRefs(isPayload);
    if (flags & 0x20) collected.prepended = readRefs(isPayload);
    if (flags & 0x40) collected.appended = readRefs(isPayload);
    if (flags & 0x8) collected.deleted = readRefs(isPayload);
    if (flags & 0x10) collected.ordered = readRefs(isPayload);
    if (flags & 0x1 || collected.explicit) {
      return { form: 'explicit', explicit: collected.explicit ?? [] };
    }
    return {
      form: 'composable',
      appended: collected.appended,
      prepended: collected.prepended,
      deleted: collected.deleted,
      ordered: collected.ordered,
    };
  }
  return undefined;
};

const pathListField = (
  file: CrateFile,
  spec: CrateSpec,
  fieldName: string,
): UsdListOp<string> | undefined => {
  for (const fIdx of fieldSetGroup(file.fieldSets, spec.fieldSetStart)) {
    const f = file.fields[fIdx];
    if (!f) continue;
    if ((file.tokens[f.tokenIndex] ?? '') !== fieldName) continue;
    if (f.valueRep.typeId !== ValueTypeId.PathListOp) continue;
    const r = new BinaryReader(file.source, f.valueRep.payload);
    const flags = r.u8At();
    const readOne = (): string[] => {
      const n = r.u64();
      const out: string[] = new Array(n);
      for (let i = 0; i < n; i += 1) out[i] = file.paths[r.u32()]?.path ?? '';
      return out;
    };
    let explicit: string[] | undefined;
    let appended: string[] | undefined;
    let prepended: string[] | undefined;
    let deleted: string[] | undefined;
    let ordered: string[] | undefined;
    if (flags & 0x2) explicit = readOne();
    if (flags & 0x4) /* added */ appended = (appended ?? []).concat(readOne());
    if (flags & 0x20) prepended = readOne();
    if (flags & 0x40) appended = (appended ?? []).concat(readOne());
    if (flags & 0x8) deleted = readOne();
    if (flags & 0x10) ordered = readOne();
    if (flags & 0x1 || explicit) return { form: 'explicit', explicit: explicit ?? [] };
    return { form: 'composable', appended, prepended, deleted, ordered };
  }
  return undefined;
};

const tokenListField = (
  file: CrateFile,
  spec: CrateSpec,
  fieldName: string,
): UsdListOp<string> | undefined => {
  for (const fIdx of fieldSetGroup(file.fieldSets, spec.fieldSetStart)) {
    const f = file.fields[fIdx];
    if (!f) continue;
    if ((file.tokens[f.tokenIndex] ?? '') !== fieldName) continue;
    if (f.valueRep.typeId !== ValueTypeId.TokenListOp && f.valueRep.typeId !== ValueTypeId.TokenVector) continue;
    if (f.valueRep.typeId === ValueTypeId.TokenVector) {
      const r = new BinaryReader(file.source, f.valueRep.payload);
      const n = r.u64();
      const out: string[] = new Array(n);
      for (let i = 0; i < n; i += 1) out[i] = file.tokens[r.u32()] ?? '';
      return { form: 'explicit', explicit: out };
    }
    const r = new BinaryReader(file.source, f.valueRep.payload);
    const flags = r.u8At();
    const readOne = (): string[] => {
      const n = r.u64();
      const out: string[] = new Array(n);
      for (let i = 0; i < n; i += 1) out[i] = file.tokens[r.u32()] ?? '';
      return out;
    };
    let explicit: string[] | undefined;
    let appended: string[] | undefined;
    let prepended: string[] | undefined;
    let deleted: string[] | undefined;
    let ordered: string[] | undefined;
    if (flags & 0x2) explicit = readOne();
    if (flags & 0x4) appended = (appended ?? []).concat(readOne());
    if (flags & 0x20) prepended = readOne();
    if (flags & 0x40) appended = (appended ?? []).concat(readOne());
    if (flags & 0x8) deleted = readOne();
    if (flags & 0x10) ordered = readOne();
    if (flags & 0x1 || explicit) return { form: 'explicit', explicit: explicit ?? [] };
    return { form: 'composable', appended, prepended, deleted, ordered };
  }
  return undefined;
};

const timeSamplesField = (
  file: CrateFile,
  spec: CrateSpec,
  _typeName: AttributeSpec['typeName'],
): ReadonlyArray<{ time: number; value: UsdValue }> | undefined => {
  for (const fIdx of fieldSetGroup(file.fieldSets, spec.fieldSetStart)) {
    const f = file.fields[fIdx];
    if (!f) continue;
    if ((file.tokens[f.tokenIndex] ?? '') !== 'timeSamples') continue;
    if (f.valueRep.typeId !== ValueTypeId.TimeSamples) continue;
    try {
      return readTimeSamples(file, f.valueRep.payload);
    } catch {
      // TimeSamples encoding varies across crate versions; surface as undefined
      // rather than failing the whole parse. A fuller implementation will be
      // added when we tackle UsdSkel animation in Phase D.
      return undefined;
    }
  }
  return undefined;
};

const readTimeSamples = (
  file: CrateFile,
  payload: number,
): ReadonlyArray<{ time: number; value: UsdValue }> | undefined => {
    const r = new BinaryReader(file.source, payload);
    // §16.3.10.31: payload is i64 offset to a DoubleVector ValueRep of timecodes,
    // then i64 offset to a values array. Both offsets are relative to their
    // own position in the file.
    const tcOffsetPos = payload + r.pos;
    const tcOffsetSigned = r.i64();
    const tcAbs = tcOffsetPos + tcOffsetSigned;
    const tcReader = new BinaryReader(file.source, tcAbs);
    const repA = decodeValueRep(tcReader.u64Big());
    const tcVal = decodeValueByRep(file, repA);
    if (!tcVal || tcVal.type !== 'double[]') return undefined;
    const times = tcVal.value;
    const valOffsetPos = payload + r.pos;
    const valOffsetSigned = r.i64();
    const valAbs = valOffsetPos + valOffsetSigned;
    const valReader = new BinaryReader(file.source, valAbs);
    const numValues = valReader.u64();
    const samples: { time: number; value: UsdValue }[] = [];
    for (let i = 0; i < numValues; i += 1) {
      const rep = decodeValueRep(valReader.u64Big());
      const v = decodeValueByRep(file, rep);
      if (v !== undefined) samples.push({ time: times[i] ?? 0, value: v });
    }
    samples.sort((a, b) => a.time - b.time);
    return samples;
};
