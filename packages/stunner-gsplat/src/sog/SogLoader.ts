import { readZipEntries } from '../container/ZipReader';
import { parseSogMeta, type SogMeta } from './SogMeta';
import type { GSplatBuffers } from '../renderer/GSplatBuffers';

export type GSplatLoadResult = {
  kind: 'sog';
  buffers: GSplatBuffers;
  bounds: {
    center: [number, number, number];
    radius: number;
  };
  meta: SogMeta;
  width: number;
  height: number;
  textures: {
    meansL: GPUTexture;
    meansU: GPUTexture;
    quats: GPUTexture;
    scales: GPUTexture;
    sh0: GPUTexture;
  };
};

const SPLAT_STRIDE_BYTES = 16;

export async function loadSogFromUrl(url: string, device: GPUDevice): Promise<GSplatLoadResult> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }

  const archiveBytes = await response.arrayBuffer();
  const entries = await readZipEntries(archiveBytes);
  const metaText = new TextDecoder('utf-8').decode(entries.get('meta.json'));
  const meta = parseSogMeta(metaText);

  const meansLBytes = entries.get(meta.means.files[0]);
  const meansUBytes = entries.get(meta.means.files[1]);
  const quatsBytes = entries.get('quats.webp');
  const scalesBytes = entries.get('scales.webp');
  const sh0Bytes = entries.get('sh0.webp');
  if (!meansLBytes || !meansUBytes || !quatsBytes || !scalesBytes || !sh0Bytes) {
    throw new Error('SOG archive is missing required payloads.');
  }

  const [meansLBitmap, meansUBitmap, quatsBitmap, scalesBitmap, sh0Bitmap] = await Promise.all([
    createImageBitmap(new Blob([toBlobBuffer(meansLBytes)])),
    createImageBitmap(new Blob([toBlobBuffer(meansUBytes)])),
    createImageBitmap(new Blob([toBlobBuffer(quatsBytes)])),
    createImageBitmap(new Blob([toBlobBuffer(scalesBytes)])),
    createImageBitmap(new Blob([toBlobBuffer(sh0Bytes)])),
  ]);

  const width = meansLBitmap.width;
  const height = meansLBitmap.height;
  const createSourceTexture = (label: string): GPUTexture => device.createTexture({
    label,
    size: [width, height, 1],
    format: 'rgba8unorm',
    // `copyExternalImageToTexture` performs an internal blit and requires
    // the destination texture to carry RENDER_ATTACHMENT usage in addition
    // to COPY_DST, or Dawn rejects it with "Destination texture needs to
    // have CopyDst and RenderAttachment usage."
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    mipLevelCount: 1,
  });

  const meansLTexture = createSourceTexture('gsplat-means-l');
  const meansUTexture = createSourceTexture('gsplat-means-u');
  const quatsTexture = createSourceTexture('gsplat-quats');
  const scalesTexture = createSourceTexture('gsplat-scales');
  const sh0Texture = createSourceTexture('gsplat-sh0');

  for (const [source, texture] of [
    [meansLBitmap, meansLTexture],
    [meansUBitmap, meansUTexture],
    [quatsBitmap, quatsTexture],
    [scalesBitmap, scalesTexture],
    [sh0Bitmap, sh0Texture],
  ] as const) {
    device.queue.copyExternalImageToTexture(
      { source, flipY: false },
      { texture, origin: [0, 0, 0] },
      [source.width, source.height],
    );
  }

  const positionsBuffer = device.createBuffer({
    size: meta.count * SPLAT_STRIDE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const rotationsBuffer = device.createBuffer({
    size: meta.count * SPLAT_STRIDE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const scalesBuffer = device.createBuffer({
    size: meta.count * SPLAT_STRIDE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const colorsBuffer = device.createBuffer({
    size: meta.count * SPLAT_STRIDE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  const bounds = computeBounds(meta);
  return {
    kind: 'sog',
    buffers: {
      positionsBuffer,
      rotationsBuffer,
      scalesBuffer,
      colorsBuffer,
      numSplats: meta.count,
    },
    bounds,
    meta,
    width,
    height,
    textures: {
      meansL: meansLTexture,
      meansU: meansUTexture,
      quats: quatsTexture,
      scales: scalesTexture,
      sh0: sh0Texture,
    },
  };
}

function computeBounds(meta: SogMeta) {
  const center = meta.means.mins.map((value, index) => (value + meta.means.maxs[index]) * 0.5) as [number, number, number];
  const radius = Math.max(0.01, Math.max(...meta.means.maxs.map((value, index) => Math.abs(value - center[index]))));
  return { center, radius };
}

function toBlobBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return buffer as ArrayBuffer;
}
