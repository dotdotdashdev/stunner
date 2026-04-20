// USDC ValueRep — see spec §16.3.9.
//
// A ValueRep is a packed u64:
//   bits  0–47 : payload (6 bytes; for inlined values, only the low 4 bytes
//                 are used)
//   bits 48–55 : type id (see Value Types table, §16.3.10.1)
//   bits 56–63 : flag byte
//                  bit 63 : IsArray
//                  bit 62 : IsInlined
//                  bit 61 : IsCompressed
//
// All other flag-byte bits are reserved.

export type ValueRep = {
  /** Type id from spec §16.3.10.1. */
  readonly typeId: number;
  readonly isArray: boolean;
  readonly isInlined: boolean;
  readonly isCompressed: boolean;
  /**
   * For inlined values: the low 4 bytes of the payload as an unsigned 32-bit
   * integer.
   * For non-inlined values: the full 48-bit payload as a `bigint` representing
   * a byte offset (or other type-specific datum). Stored as `number` when it
   * fits in JS safe integer range — which is true for all real-world files.
   */
  readonly payload: number;
  /** Raw u64 for diagnostics. */
  readonly raw: bigint;
};

const PAYLOAD_MASK = (1n << 48n) - 1n;

export const decodeValueRep = (raw: bigint): ValueRep => {
  const flags = Number((raw >> 56n) & 0xFFn);
  const typeId = Number((raw >> 48n) & 0xFFn);
  const payloadBig = raw & PAYLOAD_MASK;
  const isInlined = (flags & 0x40) !== 0;
  const payload = isInlined
    ? Number(payloadBig & 0xFFFFFFFFn)
    : (payloadBig <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(payloadBig)
      : (() => { throw new RangeError(`ValueRep payload ${payloadBig} too large for JS number`); })());
  return {
    typeId,
    isArray: (flags & 0x80) !== 0,
    isInlined,
    isCompressed: (flags & 0x20) !== 0,
    payload,
    raw,
  };
};

// -- Value Type IDs (see spec §16.3.10.1) -------------------------------------

export const ValueTypeId = {
  Invalid: 0,
  Bool: 1,
  Uchar: 2,
  Int: 3,
  Uint: 4,
  Int64: 5,
  Uint64: 6,
  Half: 7,
  Float: 8,
  Double: 9,
  String: 10,
  Token: 11,
  Asset: 12,
  Matrix2d: 13,
  Matrix3d: 14,
  Matrix4d: 15,
  Quatd: 16,
  Quatf: 17,
  Quath: 18,
  Double2: 19,
  Float2: 20,
  Half2: 21,
  Int2: 22,
  Double3: 23,
  Float3: 24,
  Half3: 25,
  Int3: 26,
  Double4: 27,
  Float4: 28,
  Half4: 29,
  Int4: 30,
  Dictionary: 31,
  TokenListOp: 32,
  StringListOp: 33,
  PathListOp: 34,
  ReferenceListOp: 35,
  IntListOp: 36,
  Int64ListOp: 37,
  UIntListOp: 38,
  UInt64ListOp: 39,
  PathVector: 40,
  TokenVector: 41,
  Specifier: 42,
  Permission: 43,
  Variability: 44,
  VariantSelectionMap: 45,
  TimeSamples: 46,
  Payload: 47,
  DoubleVector: 48,
  LayerOffsetVector: 49,
  StringVector: 50,
  ValueBlock: 51,
  Value: 52,
  UnregisteredValue: 53,
  UnregisteredValueOp: 54,
  PayloadListOp: 55,
  TimeCode: 56,
  PathExpression: 57,
  Relocates: 58,
  Splines: 59,
} as const;

export type ValueTypeIdName = keyof typeof ValueTypeId;
