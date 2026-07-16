export async function readZipEntries(bytes: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes);
  const eocdSignature = 0x06054b50;
  const eocdOffset = findSignature(view, eocdSignature, bytes.byteLength - 22, bytes.byteLength);
  if (eocdOffset < 0) {
    throw new Error('Could not locate the ZIP central directory footer.');
  }

  const centralDirectoryOffset = view.getUint32(eocdOffset + 16, true);
  const centralDirectorySize = view.getUint32(eocdOffset + 12, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);

  const entries: Array<{
    name: string;
    compressionMethod: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }> = [];

  let cursor = centralDirectoryOffset;
  const endOffset = centralDirectoryOffset + centralDirectorySize;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > endOffset) {
      throw new Error('ZIP central directory entry is truncated.');
    }
    const signature = view.getUint32(cursor, true);
    if (signature !== 0x02014b50) {
      throw new Error(`Unexpected ZIP central-directory signature 0x${signature.toString(16)}.`);
    }

    const fileNameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const fileNameBytes = new Uint8Array(bytes, cursor + 46, fileNameLength);
    const name = new TextDecoder('utf-8').decode(fileNameBytes);
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + fileNameLength + extraLength + commentLength;
  }

  const result = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name.endsWith('/')) {
      continue;
    }
    const entryBytes = await readZipEntry(bytes, entry);
    result.set(entry.name, entryBytes);
  }
  return result;
}

async function readZipEntry(bytes: ArrayBuffer, entry: { localHeaderOffset: number; compressionMethod: number; compressedSize: number; uncompressedSize: number; name: string }): Promise<Uint8Array> {
  const view = new DataView(bytes);
  const localHeaderOffset = entry.localHeaderOffset;
  if (localHeaderOffset + 30 > bytes.byteLength) {
    throw new Error(`ZIP local header for ${entry.name} is truncated.`);
  }
  const localSignature = view.getUint32(localHeaderOffset, true);
  if (localSignature !== 0x04034b50) {
    throw new Error(`Unexpected ZIP local-header signature 0x${localSignature.toString(16)} for ${entry.name}.`);
  }

  const fileNameLength = view.getUint16(localHeaderOffset + 26, true);
  const extraLength = view.getUint16(localHeaderOffset + 28, true);
  const dataOffset = localHeaderOffset + 30 + fileNameLength + extraLength;
  const dataEnd = dataOffset + entry.compressedSize;
  if (dataEnd > bytes.byteLength) {
    throw new Error(`ZIP data for ${entry.name} extends past the end of the archive.`);
  }

  const compressedBytes = new Uint8Array(bytes, dataOffset, entry.compressedSize);
  if (entry.compressionMethod === 0) {
    return compressedBytes;
  }
  if (entry.compressionMethod === 8) {
    const deflated = await inflateDeflate(compressedBytes);
    if (deflated.byteLength !== entry.uncompressedSize) {
      throw new Error(`Inflated size mismatch for ${entry.name}.`);
    }
    return deflated;
  }
  throw new Error(`Unsupported compression method ${entry.compressionMethod} for ${entry.name}.`);
}

async function inflateDeflate(compressedBytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([toBlobBuffer(compressedBytes)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const response = new Response(stream);
  const inflated = await response.arrayBuffer();
  return new Uint8Array(inflated);
}

function toBlobBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return buffer as ArrayBuffer;
}

function findSignature(view: DataView, signature: number, start: number, end: number): number {
  for (let offset = end - 4; offset >= start; offset -= 1) {
    if (view.getUint32(offset, true) === signature) {
      return offset;
    }
  }
  return -1;
}
