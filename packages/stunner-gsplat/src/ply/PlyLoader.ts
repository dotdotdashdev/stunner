import { readZipEntries } from '../container/ZipReader';
import type { GSplatBuffers } from '../renderer/GSplatBuffers';

/**
 * Result of loading a "raw" Gaussian splat asset -- one whose per-splat
 * attributes are already in the canonical world-space form the renderer's
 * project/render pipeline expects (unlike a SOG asset, which stores
 * quantized/log-encoded attributes in textures and needs a one-time GPU
 * decode pass; see `sog/SogLoader.ts`). Currently produced only by
 * `loadPlyFromUrl` below.
 */
export type GSplatRawLoadResult = {
  kind: 'raw';
  buffers: GSplatBuffers;
  bounds: {
    center: [number, number, number];
    radius: number;
  };
};

// Standard "INRIA-style" 3D Gaussian Splatting PLY vertex properties this
// loader understands. `f_rest_*` (higher-order spherical harmonics) and any
// other extra properties (e.g. `nx`/`ny`/`nz` normals) are tolerated in the
// header/stride computation but not read -- this renderer only supports the
// diffuse SH0 term.
const REQUIRED_PROPERTIES = [
  'x', 'y', 'z',
  'f_dc_0', 'f_dc_1', 'f_dc_2',
  'opacity',
  'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3',
] as const;

const SH_C0 = 0.28209479177387814;

const PLY_TYPE_SIZES: Record<string, number> = {
  char: 1, int8: 1,
  uchar: 1, uint8: 1,
  short: 2, int16: 2,
  ushort: 2, uint16: 2,
  int: 4, int32: 4,
  uint: 4, uint32: 4,
  float: 4, float32: 4,
  double: 8, float64: 8,
};

type PlyProperty = { type: string; name: string; size: number };
type PlyElement = { name: string; count: number; properties: PlyProperty[] };

/**
 * Loads a Gaussian splat asset from a plain binary PLY file, or a ZIP
 * archive containing one (detected by the ZIP local-file-header magic
 * bytes `PK\x03\x04`; the first `.ply` entry found is used, via this
 * package's own `readZipEntries`). Intended as a stand-in for
 * `loadSogFromUrl` while validating the renderer's per-splat math against
 * an uncompressed reference asset -- production assets should use the much
 * smaller SOG format instead.
 */
export async function loadPlyFromUrl(url: string, device: GPUDevice): Promise<GSplatRawLoadResult> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }

  const archiveBytes = await response.arrayBuffer();
  const plyBytes = isZipArchive(archiveBytes)
    ? await extractPlyFromZip(archiveBytes)
    : new Uint8Array(archiveBytes);

  const parsed = parsePly(plyBytes);

  const positionsBuffer = device.createBuffer({
    size: parsed.numSplats * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const rotationsBuffer = device.createBuffer({
    size: parsed.numSplats * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const scalesBuffer = device.createBuffer({
    size: parsed.numSplats * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const colorsBuffer = device.createBuffer({
    size: parsed.numSplats * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(positionsBuffer, 0, parsed.positions as unknown as ArrayBufferView<ArrayBuffer>);
  device.queue.writeBuffer(rotationsBuffer, 0, parsed.rotations as unknown as ArrayBufferView<ArrayBuffer>);
  device.queue.writeBuffer(scalesBuffer, 0, parsed.scales as unknown as ArrayBufferView<ArrayBuffer>);
  device.queue.writeBuffer(colorsBuffer, 0, parsed.colors as unknown as ArrayBufferView<ArrayBuffer>);

  return {
    kind: 'raw',
    buffers: {
      positionsBuffer,
      rotationsBuffer,
      scalesBuffer,
      colorsBuffer,
      numSplats: parsed.numSplats,
    },
    bounds: parsed.bounds,
  };
}

function isZipArchive(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 4) {
    return false;
  }
  const header = new Uint8Array(bytes, 0, 4);
  return header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
}

async function extractPlyFromZip(bytes: ArrayBuffer): Promise<Uint8Array> {
  const entries = await readZipEntries(bytes);
  for (const [name, data] of entries) {
    if (name.toLowerCase().endsWith('.ply')) {
      return data;
    }
  }
  throw new Error('ZIP archive does not contain a .ply entry.');
}

type ParsedPly = {
  numSplats: number;
  positions: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  colors: Float32Array;
  bounds: { center: [number, number, number]; radius: number };
};

function parsePly(bytes: Uint8Array): ParsedPly {
  const { vertexElement, headerLength, format } = parsePlyHeader(bytes);
  if (format !== 'binary_little_endian') {
    throw new Error(`Unsupported PLY format "${format}" (only binary_little_endian is supported).`);
  }

  const { offsets, stride } = computeLayout(vertexElement.properties);
  for (const name of REQUIRED_PROPERTIES) {
    if (!(name in offsets)) {
      throw new Error(`PLY vertex element is missing required property "${name}".`);
    }
  }

  const numSplats = vertexElement.count;
  const propertyType = new Map(vertexElement.properties.map((property) => [property.name, property.type]));
  const view = new DataView(bytes.buffer, bytes.byteOffset + headerLength, numSplats * stride);

  const readProperty = (base: number, name: string): number => {
    return readPlyValue(view, base + offsets[name], propertyType.get(name)!);
  };

  const positions = new Float32Array(numSplats * 4);
  const rotations = new Float32Array(numSplats * 4);
  const scales = new Float32Array(numSplats * 4);
  const colors = new Float32Array(numSplats * 4);

  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;

  for (let i = 0; i < numSplats; i += 1) {
    const base = i * stride;

    const x = readProperty(base, 'x');
    const y = readProperty(base, 'y');
    const z = readProperty(base, 'z');
    positions[i * 4 + 0] = x;
    positions[i * 4 + 1] = y;
    positions[i * 4 + 2] = z;
    positions[i * 4 + 3] = 1;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);

    // PLY stores (w, x, y, z); normalize (raw values aren't guaranteed unit
    // length) and reorder to this renderer's (x, y, z, w) convention.
    const qw = readProperty(base, 'rot_0');
    const qx = readProperty(base, 'rot_1');
    const qy = readProperty(base, 'rot_2');
    const qz = readProperty(base, 'rot_3');
    const qLen = Math.sqrt(qw * qw + qx * qx + qy * qy + qz * qz) || 1;
    rotations[i * 4 + 0] = qx / qLen;
    rotations[i * 4 + 1] = qy / qLen;
    rotations[i * 4 + 2] = qz / qLen;
    rotations[i * 4 + 3] = qw / qLen;

    // Scales are stored log-encoded (matches the SOG decode's `exp()` step).
    scales[i * 4 + 0] = Math.exp(readProperty(base, 'scale_0'));
    scales[i * 4 + 1] = Math.exp(readProperty(base, 'scale_1'));
    scales[i * 4 + 2] = Math.exp(readProperty(base, 'scale_2'));
    scales[i * 4 + 3] = 1;

    // f_dc_* are SH0 coefficients producing a GAMMA-space color (same
    // convention as the SOG sh0 payload -- see `decodeSh0` in
    // `renderer/GSplatRenderer.ts`), so apply the same
    // affine-then-sRGB-to-linear conversion here. Opacity is stored as a
    // pre-sigmoid logit.
    const gammaR = clamp01(0.5 + SH_C0 * readProperty(base, 'f_dc_0'));
    const gammaG = clamp01(0.5 + SH_C0 * readProperty(base, 'f_dc_1'));
    const gammaB = clamp01(0.5 + SH_C0 * readProperty(base, 'f_dc_2'));
    colors[i * 4 + 0] = srgbToLinear(gammaR);
    colors[i * 4 + 1] = srgbToLinear(gammaG);
    colors[i * 4 + 2] = srgbToLinear(gammaB);
    colors[i * 4 + 3] = sigmoid(readProperty(base, 'opacity'));
  }

  const center: [number, number, number] = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  const radius = Math.max(
    0.01,
    maxX - center[0], center[0] - minX,
    maxY - center[1], center[1] - minY,
    maxZ - center[2], center[2] - minZ,
  );

  return { numSplats, positions, rotations, scales, colors, bounds: { center, radius } };
}

function parsePlyHeader(bytes: Uint8Array): { vertexElement: PlyElement; headerLength: number; format: string } {
  // PLY headers are pure ASCII, and always precede the binary payload, so
  // scanning a bounded ASCII-decoded prefix for "end_header" is safe.
  const maxHeaderScan = Math.min(bytes.length, 1 << 20);
  const headerText = new TextDecoder('ascii').decode(bytes.subarray(0, maxHeaderScan));
  const markerIndex = headerText.indexOf('end_header');
  if (headerText.indexOf('ply') !== 0 || markerIndex < 0) {
    throw new Error('Invalid PLY file: missing "ply" magic or "end_header" marker.');
  }

  let cursor = markerIndex + 'end_header'.length;
  if (bytes[cursor] === 0x0d) {
    cursor += 1;
  }
  if (bytes[cursor] === 0x0a) {
    cursor += 1;
  }
  const headerLength = cursor;

  const lines = headerText.slice(0, markerIndex).split('\n').map((line) => line.trim()).filter((line) => line.length > 0);

  let format = '';
  const elements: PlyElement[] = [];
  let currentElement: PlyElement | null = null;
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts[0] === 'format') {
      format = parts[1];
    } else if (parts[0] === 'element') {
      currentElement = { name: parts[1], count: parseInt(parts[2], 10), properties: [] };
      elements.push(currentElement);
    } else if (parts[0] === 'property') {
      if (!currentElement) {
        continue;
      }
      if (parts[1] === 'list') {
        throw new Error(`Unsupported PLY list property "${parts[4]}" on element "${currentElement.name}".`);
      }
      const size = PLY_TYPE_SIZES[parts[1]];
      if (!size) {
        throw new Error(`Unsupported PLY property type "${parts[1]}".`);
      }
      currentElement.properties.push({ type: parts[1], name: parts[2], size });
    }
  }

  const vertexElement = elements.find((element) => element.name === 'vertex');
  if (!vertexElement) {
    throw new Error('PLY file has no "vertex" element.');
  }

  return { vertexElement, headerLength, format };
}

function computeLayout(properties: PlyProperty[]): { offsets: Record<string, number>; stride: number } {
  const offsets: Record<string, number> = {};
  let offset = 0;
  for (const property of properties) {
    offsets[property.name] = offset;
    offset += property.size;
  }
  return { offsets, stride: offset };
}

function readPlyValue(view: DataView, offset: number, type: string): number {
  switch (type) {
    case 'float': case 'float32': return view.getFloat32(offset, true);
    case 'double': case 'float64': return view.getFloat64(offset, true);
    case 'uchar': case 'uint8': return view.getUint8(offset);
    case 'char': case 'int8': return view.getInt8(offset);
    case 'ushort': case 'uint16': return view.getUint16(offset, true);
    case 'short': case 'int16': return view.getInt16(offset, true);
    case 'uint': case 'uint32': return view.getUint32(offset, true);
    case 'int': case 'int32': return view.getInt32(offset, true);
    default: throw new Error(`Unsupported PLY property type "${type}".`);
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}
