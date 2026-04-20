// Little-endian binary reader. The USDC crate format stores all multi-byte
// integers little-endian (spec §16.3.2), so the reader is little-endian only.
//
// All offsets are u64 in the spec; we accept both `number` (when it fits in
// 53 bits) and `bigint` for safety. Section sizes encountered in the wild are
// well under 2^53, so we coerce to `number` after a range check.

export class BinaryReader {
  private readonly view: DataView;
  private readonly u8: Uint8Array;
  pos: number;

  constructor(buffer: ArrayBuffer | Uint8Array, byteOffset = 0, byteLength?: number) {
    if (buffer instanceof Uint8Array) {
      this.view = new DataView(buffer.buffer, buffer.byteOffset + byteOffset, byteLength ?? buffer.byteLength - byteOffset);
      this.u8 = new Uint8Array(buffer.buffer, buffer.byteOffset + byteOffset, byteLength ?? buffer.byteLength - byteOffset);
    } else {
      this.view = new DataView(buffer, byteOffset, byteLength ?? buffer.byteLength - byteOffset);
      this.u8 = new Uint8Array(buffer, byteOffset, byteLength ?? buffer.byteLength - byteOffset);
    }
    this.pos = 0;
  }

  get length(): number {
    return this.view.byteLength;
  }

  seek(p: number): void {
    if (p < 0 || p > this.length) {
      throw new RangeError(`BinaryReader.seek out of bounds: ${p} of ${this.length}`);
    }
    this.pos = p;
  }

  skip(n: number): void {
    this.seek(this.pos + n);
  }

  remaining(): number {
    return this.length - this.pos;
  }

  bytes(n: number): Uint8Array {
    const out = this.u8.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** Copy n bytes into a freshly-allocated Uint8Array. */
  readBytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    out.set(this.u8.subarray(this.pos, this.pos + n));
    this.pos += n;
    return out;
  }

  u8At(): number { const v = this.view.getUint8(this.pos); this.pos += 1; return v; }
  i8At(): number { const v = this.view.getInt8(this.pos); this.pos += 1; return v; }
  u16(): number { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i16(): number { const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u32(): number { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32(): number { const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f32(): number { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f64(): number { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }

  u64Big(): bigint {
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }
  i64Big(): bigint {
    const v = this.view.getBigInt64(this.pos, true);
    this.pos += 8;
    return v;
  }

  /** Read a u64 and coerce to JS number (throws if > 2^53 - 1). */
  u64(): number {
    const v = this.u64Big();
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError(`u64 value ${v} exceeds JS safe integer range`);
    }
    return Number(v);
  }
  /** Read an i64 and coerce to JS number (throws if outside safe range). */
  i64(): number {
    const v = this.i64Big();
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    if (v > max || v < -max) {
      throw new RangeError(`i64 value ${v} exceeds JS safe integer range`);
    }
    return Number(v);
  }

  /** Read a NUL-terminated ASCII string of fixed total field size. */
  fixedAscii(byteLen: number): string {
    const slice = this.u8.subarray(this.pos, this.pos + byteLen);
    this.pos += byteLen;
    let end = 0;
    while (end < slice.length && slice[end] !== 0) end += 1;
    let out = '';
    for (let i = 0; i < end; i += 1) out += String.fromCharCode(slice[i]!);
    return out;
  }
}

/** UTF-8 decode helper. */
const UTF8 = new TextDecoder('utf-8');
export const decodeUtf8 = (bytes: Uint8Array): string => UTF8.decode(bytes);
