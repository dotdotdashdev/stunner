import type { MeshGeometry } from './MeshTypes';
import { VERTEX_STRIDE_BYTES } from './MeshTypes';

const F32_PER_VERTEX = VERTEX_STRIDE_BYTES / 4; // 12

/**
 * Engine-level displacement / tessellation utilities.
 *
 * WebGPU does not expose hardware tessellation. Subdividing on the 
 * CPU and baking the displacement into the geometry produces a 
 * single source of truth that every pass consumes consistently.
 *
 * Both helpers operate on the engine's interleaved vertex layout
 * (`pos3, normal3, uv2, tangent4` — 12 f32s per vertex).
 */

// ── Subdivision ───────────────────────────────────────────────────────────────

/**
 * Uniformly subdivide every triangle of `geometry` by inserting midpoints on
 * each edge (1 → 4 triangles per iteration). Position, normal, UV and tangent
 * are linearly interpolated along edges; normal/tangent are renormalized.
 *
 * Use this to add the geometric resolution displacement maps need to express
 * their detail. Each iteration multiplies vertex/index count by ~4; budget
 * accordingly.
 *
 * `tessellationFactor` (default `1`) is multiplied into `iterations` before
 * flooring; pass `RendererConfig.performance.lod.tessellationFactor` to let
 * the LOD system scale displacement detail. The effective iteration count
 * is `floor(iterations * tessellationFactor)` and is clamped to `>= 0`, so
 * a factor of `0.5` halves subdivision (which itself quarters triangle
 * growth).
 */
export const subdivideGeometry = (
  geometry: MeshGeometry,
  iterations: number,
  tessellationFactor: number = 1,
): MeshGeometry => {
  const scaled = Math.max(0, Math.floor(iterations * tessellationFactor));
  let current = geometry;
  for (let i = 0; i < scaled; i += 1) {
    current = subdivideOnce(current);
  }
  return current;
};

const subdivideOnce = (geometry: MeshGeometry): MeshGeometry => {
  const srcVerts = geometry.vertices;
  const srcIndices = geometry.indices;
  const srcVertexCount = geometry.vertexCount;
  const triCount = geometry.indexCount / 3;

  // Output preallocation: each triangle becomes 4, sharing midpoints across
  // adjacent triangles via an edge → midpoint-vertex-index map.
  const newTriCount = triCount * 4;
  const newIndices = new Uint32Array(newTriCount * 3);

  // Conservative upper bound: original verts + one midpoint per edge.
  // Each tri has 3 edges, each edge typically shared by 2 tris → ≈ 1.5 * triCount
  // new vertices. Allocate the worst case (3 * triCount) and shrink.
  const maxNewVerts = srcVertexCount + triCount * 3;
  const newVerts = new Float32Array(maxNewVerts * F32_PER_VERTEX);
  newVerts.set(srcVerts.subarray(0, srcVertexCount * F32_PER_VERTEX));
  let nextVertex = srcVertexCount;

  const midpointCache = new Map<number, number>();
  const edgeKey = (a: number, b: number): number => {
    // Symmetric pair key. Index space is ≤ 2^21 which fits safely in 2^21 * 2^21
    // = 2^42 — within JS safe-integer range.
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    return lo * 4194304 + hi; // 4194304 = 2^22 (gives headroom over 2^21).
  };

  const getMidpoint = (a: number, b: number): number => {
    const key = edgeKey(a, b);
    const cached = midpointCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const idx = nextVertex;
    nextVertex += 1;
    const aBase = a * F32_PER_VERTEX;
    const bBase = b * F32_PER_VERTEX;
    const out = idx * F32_PER_VERTEX;
    // Position (lerp).
    newVerts[out + 0] = (srcVerts[aBase + 0] + srcVerts[bBase + 0]) * 0.5;
    newVerts[out + 1] = (srcVerts[aBase + 1] + srcVerts[bBase + 1]) * 0.5;
    newVerts[out + 2] = (srcVerts[aBase + 2] + srcVerts[bBase + 2]) * 0.5;
    // Normal (lerp + normalize).
    let nx = (srcVerts[aBase + 3] + srcVerts[bBase + 3]) * 0.5;
    let ny = (srcVerts[aBase + 4] + srcVerts[bBase + 4]) * 0.5;
    let nz = (srcVerts[aBase + 5] + srcVerts[bBase + 5]) * 0.5;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;
    newVerts[out + 3] = nx;
    newVerts[out + 4] = ny;
    newVerts[out + 5] = nz;
    // UV (lerp).
    newVerts[out + 6] = (srcVerts[aBase + 6] + srcVerts[bBase + 6]) * 0.5;
    newVerts[out + 7] = (srcVerts[aBase + 7] + srcVerts[bBase + 7]) * 0.5;
    // Tangent xyz (lerp + normalize), preserve w (handedness).
    let tx = (srcVerts[aBase + 8] + srcVerts[bBase + 8]) * 0.5;
    let ty = (srcVerts[aBase + 9] + srcVerts[bBase + 9]) * 0.5;
    let tz = (srcVerts[aBase + 10] + srcVerts[bBase + 10]) * 0.5;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen; ty /= tLen; tz /= tLen;
    newVerts[out + 8] = tx;
    newVerts[out + 9] = ty;
    newVerts[out + 10] = tz;
    newVerts[out + 11] = srcVerts[aBase + 11];
    midpointCache.set(key, idx);
    return idx;
  };

  let outI = 0;
  for (let t = 0; t < triCount; t += 1) {
    const ia = srcIndices[t * 3 + 0];
    const ib = srcIndices[t * 3 + 1];
    const ic = srcIndices[t * 3 + 2];
    const mab = getMidpoint(ia, ib);
    const mbc = getMidpoint(ib, ic);
    const mca = getMidpoint(ic, ia);
    // 4 new triangles preserving original winding.
    newIndices[outI++] = ia;  newIndices[outI++] = mab; newIndices[outI++] = mca;
    newIndices[outI++] = ib;  newIndices[outI++] = mbc; newIndices[outI++] = mab;
    newIndices[outI++] = ic;  newIndices[outI++] = mca; newIndices[outI++] = mbc;
    newIndices[outI++] = mab; newIndices[outI++] = mbc; newIndices[outI++] = mca;
  }

  const usedVerts = nextVertex;
  // Trim the vertex buffer to the actually used range.
  const trimmed = newVerts.length === usedVerts * F32_PER_VERTEX
    ? newVerts
    : newVerts.slice(0, usedVerts * F32_PER_VERTEX);

  return {
    vertices: trimmed,
    indices: newIndices,
    vertexCount: usedVerts,
    indexCount: newIndices.length,
  };
};

// ── Displacement ──────────────────────────────────────────────────────────────

export type HeightSampler = (u: number, v: number) => number;

export type DisplacementChannel = 'r' | 'g' | 'b' | 'a' | 'luminance';

export type ImageDisplacementOptions = {
  /** World-space height multiplier. */
  scale: number;
  /** Constant world-space offset added to the sampled height. Default `0`. */
  bias?: number;
  /** Source channel (after sRGB → linear). Default `'r'`. */
  channel?: DisplacementChannel;
  /** UV tiling that matches the material's `uvScaleOffset.xy`. Default `[1, 1]`. */
  uvScale?: [number, number];
  /** UV offset that matches the material's `uvScaleOffset.zw`. Default `[0, 0]`. */
  uvOffset?: [number, number];
  /**
   * Recompute per-vertex normals from the displaced positions after
   * displacement so lighting picks up the new surface. Default `true`.
   */
  recomputeNormals?: boolean;
};

/**
 * Sample `image` at each vertex's UV (with the given tiling) and offset
 * the position along the original normal by `height * scale + bias`.
 *
 * The image is decoded once via an offscreen canvas and read in sRGB →
 * linear gamma so luminance corresponds to perceived brightness in the
 * source PNG/JPG. The geometry is mutated in place and returned.
 */
export const applyImageDisplacement = (
  geometry: MeshGeometry,
  image: ImageBitmap | HTMLImageElement,
  options: ImageDisplacementOptions,
): MeshGeometry => {
  const sampler = createImageHeightSampler(image, options.channel ?? 'r');
  return applyHeightDisplacement(geometry, sampler, options);
};

/**
 * Lower-level API: displace using a caller-supplied `(u, v) → height` sampler.
 * Heights are interpreted in the same units as positions in the geometry
 * (meters for the rest of the engine).
 */
export const applyHeightDisplacement = (
  geometry: MeshGeometry,
  sampler: HeightSampler,
  options: ImageDisplacementOptions,
): MeshGeometry => {
  const verts = geometry.vertices;
  const vertexCount = geometry.vertexCount;
  const scale = options.scale;
  const bias = options.bias ?? 0;
  const uScale = options.uvScale?.[0] ?? 1;
  const vScale = options.uvScale?.[1] ?? 1;
  const uOffset = options.uvOffset?.[0] ?? 0;
  const vOffset = options.uvOffset?.[1] ?? 0;

  for (let i = 0; i < vertexCount; i += 1) {
    const base = i * F32_PER_VERTEX;
    const u = verts[base + 6] * uScale + uOffset;
    const v = verts[base + 7] * vScale + vOffset;
    const h = sampler(u, v) * scale + bias;
    verts[base + 0] += verts[base + 3] * h;
    verts[base + 1] += verts[base + 4] * h;
    verts[base + 2] += verts[base + 5] * h;
  }

  if (options.recomputeNormals !== false) {
    recomputeFlatNormals(geometry);
  }

  return geometry;
};

/**
 * Replace per-vertex normals with the area-weighted average of incident
 * face normals. Tangent xyz are reprojected onto the new tangent plane to
 * keep the basis valid for normal mapping; tangent.w (handedness) is left
 * untouched.
 *
 * Authored normals are used as a *reference direction* — if the recomputed
 * normal ends up pointing opposite the authored one (which happens when a
 * mesh's triangle winding is inconsistent across regions, as it is for
 * `createCircle`'s centre-fan vs. ring-strips), the recomputed normal is
 * flipped so the surface keeps facing the same way. Without this, baking
 * displacement onto such a mesh would silently invert it and the renderer
 * would backface-cull it.
 */
export const recomputeFlatNormals = (geometry: MeshGeometry): void => {
  const verts = geometry.vertices;
  const indices = geometry.indices;
  const vertexCount = geometry.vertexCount;
  const accum = new Float32Array(vertexCount * 3);

  const triCount = geometry.indexCount / 3;
  for (let t = 0; t < triCount; t += 1) {
    const ia = indices[t * 3 + 0];
    const ib = indices[t * 3 + 1];
    const ic = indices[t * 3 + 2];
    const aB = ia * F32_PER_VERTEX;
    const bB = ib * F32_PER_VERTEX;
    const cB = ic * F32_PER_VERTEX;
    const ax = verts[aB + 0]; const ay = verts[aB + 1]; const az = verts[aB + 2];
    const bx = verts[bB + 0]; const by = verts[bB + 1]; const bz = verts[bB + 2];
    const cx = verts[cB + 0]; const cy = verts[cB + 1]; const cz = verts[cB + 2];
    const e1x = bx - ax; const e1y = by - ay; const e1z = bz - az;
    const e2x = cx - ax; const e2y = cy - ay; const e2z = cz - az;
    // Area-weighted (length of the cross product = 2 * triangle area).
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    // Align this face normal with each vertex's authored normal so that
    // accumulation across inconsistently-wound regions doesn't cancel out.
    for (const i of [ia, ib, ic]) {
      const base = i * F32_PER_VERTEX;
      const refX = verts[base + 3];
      const refY = verts[base + 4];
      const refZ = verts[base + 5];
      const dot = nx * refX + ny * refY + nz * refZ;
      const sx = dot < 0 ? -nx : nx;
      const sy = dot < 0 ? -ny : ny;
      const sz = dot < 0 ? -nz : nz;
      accum[i * 3 + 0] += sx;
      accum[i * 3 + 1] += sy;
      accum[i * 3 + 2] += sz;
    }
  }

  for (let i = 0; i < vertexCount; i += 1) {
    let nx = accum[i * 3 + 0];
    let ny = accum[i * 3 + 1];
    let nz = accum[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const base = i * F32_PER_VERTEX;
    verts[base + 3] = nx;
    verts[base + 4] = ny;
    verts[base + 5] = nz;
    // Re-orthogonalise the tangent against the new normal.
    let tx = verts[base + 8];
    let ty = verts[base + 9];
    let tz = verts[base + 10];
    const dot = tx * nx + ty * ny + tz * nz;
    tx -= dot * nx;
    ty -= dot * ny;
    tz -= dot * nz;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    verts[base + 8] = tx / tLen;
    verts[base + 9] = ty / tLen;
    verts[base + 10] = tz / tLen;
  }
};

// ── Image sampling ────────────────────────────────────────────────────────────

const SRGB_TO_LINEAR_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const c = i / 255;
    lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return lut;
})();

const createImageHeightSampler = (
  image: ImageBitmap | HTMLImageElement,
  channel: DisplacementChannel,
): HeightSampler => {
  const width = (image as ImageBitmap).width ?? (image as HTMLImageElement).naturalWidth;
  const height = (image as ImageBitmap).height ?? (image as HTMLImageElement).naturalHeight;
  if (!width || !height) {
    throw new Error('applyImageDisplacement: source image has zero dimensions');
  }
  // Prefer a regular HTMLCanvasElement when a `document` is available.
  // iOS Safari's `OffscreenCanvas` 2D backend has long-standing bugs where
  // `getImageData()` returns all-zero pixels after `drawImage(ImageBitmap)`,
  // which silently flattens displaced terrain. The `OffscreenCanvas` path is
  // kept only for worker contexts where there is no `document`.
  const canvas: OffscreenCanvas | HTMLCanvasElement = typeof document !== 'undefined'
    ? (() => {
      const c = document.createElement('canvas');
      c.width = width; c.height = height;
      return c;
    })()
    : new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', {
    willReadFrequently: true,
  }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) {
    throw new Error('applyImageDisplacement: unable to acquire 2D context');
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx.drawImage(image as any, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;

  const channelOffset =
    channel === 'r' ? 0 :
    channel === 'g' ? 1 :
    channel === 'b' ? 2 :
    channel === 'a' ? 3 :
    /* luminance */ -1;

  return (u, v) => {
    // Wrap UV (matches the renderer's repeat sampler). We use mirrored
    // wrapping at negative coords for stability around 0.
    const wu = u - Math.floor(u);
    const wv = 1 - (v - Math.floor(v));
    const x = Math.min(width - 1, Math.max(0, Math.floor(wu * width)));
    const y = Math.min(height - 1, Math.max(0, Math.floor(wv * height)));
    const idx = (y * width + x) * 4;
    if (channelOffset === -1) {
      const r = SRGB_TO_LINEAR_LUT[data[idx + 0]];
      const g = SRGB_TO_LINEAR_LUT[data[idx + 1]];
      const b = SRGB_TO_LINEAR_LUT[data[idx + 2]];
      return r * 0.2126 + g * 0.7152 + b * 0.0722;
    }
    if (channelOffset === 3) {
      // Alpha is linear.
      return data[idx + 3] / 255;
    }
    return SRGB_TO_LINEAR_LUT[data[idx + channelOffset]];
  };
};

/**
 * Convenience: fetch an image URL and decode it into an `ImageBitmap`
 * suitable for `applyImageDisplacement`. Honours the same-origin / CORS
 * rules of the host page.
 */
export const loadDisplacementImage = async (url: string): Promise<ImageBitmap> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`loadDisplacementImage: HTTP ${response.status} for ${url}`);
  }
  const blob = await response.blob();
  return createImageBitmap(blob);
};
