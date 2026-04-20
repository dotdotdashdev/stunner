// USDC compressed integer array decoder — see spec §16.3.7.2.
//
// Layout after LZ4 decompression:
//   common: signed integer of the array's size (int32 for 32-bit arrays,
//           int64 for 64-bit arrays)
//   codes : 2 bits per output value, packed little-endian within each byte,
//           padded to a byte boundary
//   data  : sequence of values whose width depends on the matching codepoint
//
// Codepoint table:
//   00 → use the common value
//   01 → quarter-width signed int  (int8 for 32-bit arrays, int16 for 64-bit)
//   10 → half-width signed int     (int16 for 32-bit, int32 for 64-bit)
//   11 → full-width signed int     (int32 for 32-bit, int64 for 64-bit)
//
// The decoded values are *deltas* from the previous element; the first
// element's "previous" is 0. After delta-decode, the values are absolute.

import { usdcLz4DecompressBounded } from './Lz4';

export type IntCompressedKind = 'i32' | 'i64';

const decodeCommonValueU64 = (
  data: Uint8Array,
  pos: number,
  kind: IntCompressedKind,
): { value: bigint; pos: number } => {
  if (kind === 'i32') {
    const v = (
      data[pos]! | (data[pos + 1]! << 8) | (data[pos + 2]! << 16) | (data[pos + 3]! << 24)
    ) | 0;
    return { value: BigInt(v), pos: pos + 4 };
  }
  const lo = BigInt(
    data[pos]! | (data[pos + 1]! << 8) | (data[pos + 2]! << 16) | (data[pos + 3]! << 24),
  ) & 0xFFFFFFFFn;
  const hi = BigInt(
    (data[pos + 4]! | (data[pos + 5]! << 8) | (data[pos + 6]! << 16) | (data[pos + 7]! << 24)) | 0,
  );
  return { value: (hi << 32n) | lo, pos: pos + 8 };
};

const readSigned = (
  data: Uint8Array,
  pos: number,
  width: 1 | 2 | 4 | 8,
): { value: bigint; pos: number } => {
  switch (width) {
    case 1: {
      let v = data[pos]!;
      if (v & 0x80) v -= 0x100;
      return { value: BigInt(v), pos: pos + 1 };
    }
    case 2: {
      let v = data[pos]! | (data[pos + 1]! << 8);
      if (v & 0x8000) v -= 0x10000;
      return { value: BigInt(v), pos: pos + 2 };
    }
    case 4: {
      const v = (
        data[pos]! | (data[pos + 1]! << 8) | (data[pos + 2]! << 16) | (data[pos + 3]! << 24)
      ) | 0;
      return { value: BigInt(v), pos: pos + 4 };
    }
    case 8: {
      const lo = BigInt(
        data[pos]! | (data[pos + 1]! << 8) | (data[pos + 2]! << 16) | (data[pos + 3]! << 24),
      ) & 0xFFFFFFFFn;
      const hi = BigInt(
        (data[pos + 4]! | (data[pos + 5]! << 8) | (data[pos + 6]! << 16) | (data[pos + 7]! << 24)) | 0,
      );
      const u = (hi << 32n) | lo;
      // Sign-extend from 64 bits.
      return { value: u >= (1n << 63n) ? u - (1n << 64n) : u, pos: pos + 8 };
    }
  }
};

/**
 * Decode a USDC compressed-integer array. `compressedSize` is the size of
 * the LZ4-compressed payload that immediately follows in the source buffer.
 * `count` is the number of output integers (known from the section header).
 *
 * Returns BigInt values; callers can downcast to `number` or `Int32Array` as
 * needed.
 */
export const decodeCompressedIntArrayBig = (
  compressedPayload: Uint8Array,
  count: number,
  kind: IntCompressedKind,
): bigint[] => {
  if (count === 0) return [];

  // The decompressed buffer size is bounded by:
  //   common (4 or 8 bytes) + ceil(2*count/8) bytes of codes + worst-case data
  // But callers don't know it directly. The spec says the section's outer
  // wrapper provides total uncompressed size implicitly via the algorithm
  // structure. We size by reading an upper bound and rely on LZ4 raw decode
  // matching the recorded uncompressed size — but we don't have that here.
  //
  // Trick: we compute the maximum possible uncompressed size and call LZ4 raw
  // decode in a streaming-ish way. The chunked LZ4 wrapper (`usdcLz4Decompress`)
  // requires a known size, however. So in compressed integer arrays we use the
  // simpler pattern from the spec: a single block. We attempt decode at the
  // worst-case size (codes + max-width data + common).
  const commonSize = kind === 'i32' ? 4 : 8;
  const fullWidth = kind === 'i32' ? 4 : 8;
  const codeBytes = Math.ceil((count * 2) / 8);
  const worstUncompressed = commonSize + codeBytes + count * fullWidth;
  const data = usdcLz4DecompressBounded(compressedPayload, worstUncompressed);

  let pos = 0;
  const com = decodeCommonValueU64(data, pos, kind);
  pos = com.pos;
  const common = com.value;

  const codeStart = pos;
  pos += codeBytes;

  const out: bigint[] = new Array(count);
  let prev = 0n;
  for (let i = 0; i < count; i += 1) {
    const byte = data[codeStart + (i >>> 2)]!;
    const code = (byte >> ((i & 3) * 2)) & 0x3;
    let delta: bigint;
    switch (code) {
      case 0:
        delta = common;
        break;
      case 1: {
        const r = readSigned(data, pos, kind === 'i32' ? 1 : 2);
        delta = r.value;
        pos = r.pos;
        break;
      }
      case 2: {
        const r = readSigned(data, pos, kind === 'i32' ? 2 : 4);
        delta = r.value;
        pos = r.pos;
        break;
      }
      default: {
        const r = readSigned(data, pos, kind === 'i32' ? 4 : 8);
        delta = r.value;
        pos = r.pos;
        break;
      }
    }
    prev = prev + delta;
    out[i] = prev;
  }
  return out;
};

/** Convenience: decode and downcast to JS `number` (asserts safe range). */
export const decodeCompressedIntArray = (
  compressedPayload: Uint8Array,
  count: number,
  kind: IntCompressedKind,
): number[] => {
  const big = decodeCompressedIntArrayBig(compressedPayload, count, kind);
  const out = new Array<number>(big.length);
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  for (let i = 0; i < big.length; i += 1) {
    const v = big[i]!;
    if (v > max || v < -max) {
      throw new RangeError(`compressed int value ${v} exceeds JS safe integer range`);
    }
    out[i] = Number(v);
  }
  return out;
};
