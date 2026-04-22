// Minimal LZ4 raw block decoder.
//
// The USDC crate format compresses sections and chunks with LZ4 raw block
// format (LZ4_decompress_safe). We implement just the decoder.
//
// LZ4 block format reference: https://lz4.github.io/lz4/lz4_Block_format.html
//
// Sequence layout:
//   token (1 byte) = (literalLength << 4) | matchLength
//   if literalLength == 15: read length bytes (each adds 255, last one < 255)
//   literals (literalLength bytes copied verbatim)
//   offset (2 bytes little-endian) — only if NOT the last sequence
//   if matchLength == 15: read length bytes (same encoding)
//   matchLength + 4 bytes are copied from `outputPos - offset`
//
// Last sequence omits the match (offset + matchLength).

export class Lz4DecodeError extends Error {}

/**
 * Decode an LZ4 raw block. `dstCapacity` is the maximum number of bytes that
 * can be produced. The actual decoded length is the returned array's
 * `byteLength` and may be smaller (LZ4 raw blocks don't carry their
 * decompressed size; we stop when the input is exhausted).
 */
export const lz4DecodeBlock = (input: Uint8Array, dstCapacity: number): Uint8Array => {
  const out = new Uint8Array(dstCapacity);
  let inPos = 0;
  let outPos = 0;
  const inLen = input.length;

  while (inPos < inLen) {
    const token = input[inPos]!;
    inPos += 1;

    let litLen = token >>> 4;
    if (litLen === 15) {
      while (true) {
        if (inPos >= inLen) throw new Lz4DecodeError('truncated literal length');
        const b = input[inPos]!;
        inPos += 1;
        litLen += b;
        if (b !== 255) break;
      }
    }

    if (litLen > 0) {
      if (inPos + litLen > inLen) throw new Lz4DecodeError('literal copy overruns input');
      if (outPos + litLen > out.length) throw new Lz4DecodeError('literal copy overruns output');
      out.set(input.subarray(inPos, inPos + litLen), outPos);
      inPos += litLen;
      outPos += litLen;
    }

    if (inPos >= inLen) {
      // End of block: last sequence has no match.
      break;
    }

    if (inPos + 2 > inLen) throw new Lz4DecodeError('truncated match offset');
    const offset = input[inPos]! | (input[inPos + 1]! << 8);
    inPos += 2;
    if (offset === 0) throw new Lz4DecodeError('invalid 0 match offset');

    let matchLen = token & 0x0F;
    if (matchLen === 15) {
      while (true) {
        if (inPos >= inLen) throw new Lz4DecodeError('truncated match length');
        const b = input[inPos]!;
        inPos += 1;
        matchLen += b;
        if (b !== 255) break;
      }
    }
    matchLen += 4; // minMatch

    const matchSrc = outPos - offset;
    if (matchSrc < 0) throw new Lz4DecodeError('match references before output start');
    if (outPos + matchLen > out.length) {
      throw new Lz4DecodeError(`match overruns output: outPos=${outPos} len=${matchLen} cap=${out.length}`);
    }
    // Byte-by-byte to allow overlap (RLE).
    for (let i = 0; i < matchLen; i += 1) {
      out[outPos + i] = out[matchSrc + i]!;
    }
    outPos += matchLen;
  }

  return out.subarray(0, outPos);
};

/**
 * USDC's chunked LZ4 wrapper, as implemented in OpenUSD
 * `pxr/base/tf/fastCompression.cpp`. The format is:
 *
 *   u8  numChunks
 *   for each chunk:
 *     u32 compressedSize (little-endian)
 *     compressedSize bytes (LZ4 raw block)
 *
 * Each chunk decompresses to up to `LZ4_MAX_INPUT_SIZE` (127 KiB) bytes; the
 * final chunk is the remainder. The total decompressed size is supplied by
 * the caller (always known from the surrounding section header in USDC).
 *
 * Note: the published USD spec text describes 8-byte fields for both, but
 * actual files written by OpenUSD use the layout above. We follow OpenUSD.
 */
export const LZ4_MAX_INPUT_SIZE = 127 * 1024;

export const usdcLz4Decompress = (
  input: Uint8Array,
  decompressedSize: number,
): Uint8Array => {
  if (input.length < 1) throw new Lz4DecodeError('USDC LZ4 buffer too small');
  const numChunks = input[0]!;
  if (numChunks === 0) {
    const decoded = lz4DecodeBlock(input.subarray(1), decompressedSize);
    if (decoded.length !== decompressedSize) {
      throw new Lz4DecodeError(`expected ${decompressedSize} bytes, got ${decoded.length}`);
    }
    return decoded;
  }
  const out = new Uint8Array(decompressedSize);
  let inPos = 1;
  let outPos = 0;
  for (let c = 0; c < numChunks; c += 1) {
    if (inPos + 4 > input.length) throw new Lz4DecodeError('truncated chunk size');
    const compressedSize =
      input[inPos]! | (input[inPos + 1]! << 8) | (input[inPos + 2]! << 16) | (input[inPos + 3]! << 24);
    inPos += 4;
    if (inPos + compressedSize > input.length) {
      throw new Lz4DecodeError('chunk extends past buffer');
    }
    const chunkUncompressedSize = c === numChunks - 1
      ? decompressedSize - outPos
      : Math.min(LZ4_MAX_INPUT_SIZE, decompressedSize - outPos);
    const chunk = lz4DecodeBlock(
      input.subarray(inPos, inPos + compressedSize),
      chunkUncompressedSize,
    );
    if (chunk.length !== chunkUncompressedSize) {
      throw new Lz4DecodeError(`chunk ${c}: expected ${chunkUncompressedSize} bytes, got ${chunk.length}`);
    }
    out.set(chunk, outPos);
    outPos += chunk.length;
    inPos += compressedSize;
  }
  if (outPos !== decompressedSize) {
    throw new Lz4DecodeError(`USDC LZ4: expected ${decompressedSize} bytes, got ${outPos}`);
  }
  return out;
};

/**
 * Like `usdcLz4Decompress` but doesn't require an exact decompressed size —
 * accepts an upper-bound capacity and returns however many bytes the LZ4
 * blocks produced. Used for compressed integer arrays whose pre-LZ4 size is
 * variable but bounded by a known worst case.
 */
export const usdcLz4DecompressBounded = (
  input: Uint8Array,
  maxDecompressedSize: number,
): Uint8Array => {
  if (input.length < 1) throw new Lz4DecodeError('USDC LZ4 buffer too small');
  const numChunks = input[0]!;
  if (numChunks === 0) {
    return lz4DecodeBlock(input.subarray(1), maxDecompressedSize);
  }
  const out = new Uint8Array(maxDecompressedSize);
  let inPos = 1;
  let outPos = 0;
  for (let c = 0; c < numChunks; c += 1) {
    if (inPos + 4 > input.length) throw new Lz4DecodeError('truncated chunk size');
    const compressedSize =
      input[inPos]! | (input[inPos + 1]! << 8) | (input[inPos + 2]! << 16) | (input[inPos + 3]! << 24);
    inPos += 4;
    if (inPos + compressedSize > input.length) {
      throw new Lz4DecodeError('chunk extends past buffer');
    }
    const remainingCap = maxDecompressedSize - outPos;
    const chunk = lz4DecodeBlock(
      input.subarray(inPos, inPos + compressedSize),
      Math.min(LZ4_MAX_INPUT_SIZE, remainingCap),
    );
    out.set(chunk, outPos);
    outPos += chunk.length;
    inPos += compressedSize;
  }
  return out.subarray(0, outPos);
};
