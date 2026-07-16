import type { MeshGeometry } from './MeshTypes.ts';
import { VERTEX_STRIDE_BYTES } from './MeshTypes.ts';
import type { Mat4 } from '../../math/Matrix.ts';

// ── Utility functions ─────────────────────────────────────────────────────────

const F32_PER_VERTEX = VERTEX_STRIDE_BYTES / 4; // 12

/** Axis-aligned bounding box, in whatever space its vertices were expressed. */
export type MeshBounds = {
  min: [number, number, number];
  max: [number, number, number];
  /** `(min + max) / 2`, provided for convenience. */
  center: [number, number, number];
  /** `max - min`, provided for convenience. */
  size: [number, number, number];
};

/**
 * Compute the local-space axis-aligned bounding box of `geometry` by scanning
 * its `position` attribute. Returns a degenerate (all-zero) box for empty
 * geometry.
 */
export const computeMeshGeometryBounds = (geometry: MeshGeometry): MeshBounds => {
  const { vertices, vertexCount } = geometry;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i += 1) {
    const base = i * F32_PER_VERTEX;
    const x = vertices[base]!, y = vertices[base + 1]!, z = vertices[base + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (vertexCount === 0) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    size: [maxX - minX, maxY - minY, maxZ - minZ],
  };
};

/**
 * Re-express `bounds` in the space produced by transforming it through
 * `transform`. Transforms all 8 corners of the box and re-fits an
 * axis-aligned box around them — exact for the box itself, though it may be
 * a looser fit than re-scanning the source vertices when `transform`
 * includes rotation.
 */
export const transformMeshBounds = (bounds: MeshBounds, transform: Mat4): MeshBounds => {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  let outMinX = Infinity, outMinY = Infinity, outMinZ = Infinity;
  let outMaxX = -Infinity, outMaxY = -Infinity, outMaxZ = -Infinity;
  for (const x of [minX, maxX]) {
    for (const y of [minY, maxY]) {
      for (const z of [minZ, maxZ]) {
        const wx = transform[0]! * x + transform[4]! * y + transform[8]! * z + transform[12]!;
        const wy = transform[1]! * x + transform[5]! * y + transform[9]! * z + transform[13]!;
        const wz = transform[2]! * x + transform[6]! * y + transform[10]! * z + transform[14]!;
        if (wx < outMinX) outMinX = wx;
        if (wx > outMaxX) outMaxX = wx;
        if (wy < outMinY) outMinY = wy;
        if (wy > outMaxY) outMaxY = wy;
        if (wz < outMinZ) outMinZ = wz;
        if (wz > outMaxZ) outMaxZ = wz;
      }
    }
  }
  return {
    min: [outMinX, outMinY, outMinZ],
    max: [outMaxX, outMaxY, outMaxZ],
    center: [(outMinX + outMaxX) / 2, (outMinY + outMaxY) / 2, (outMinZ + outMaxZ) / 2],
    size: [outMaxX - outMinX, outMaxY - outMinY, outMaxZ - outMinZ],
  };
};

/** Merge two bounding boxes into the smallest box that contains both. */
export const mergeMeshBounds = (a: MeshBounds, b: MeshBounds): MeshBounds => {
  const min: [number, number, number] = [
    Math.min(a.min[0], b.min[0]),
    Math.min(a.min[1], b.min[1]),
    Math.min(a.min[2], b.min[2]),
  ];
  const max: [number, number, number] = [
    Math.max(a.max[0], b.max[0]),
    Math.max(a.max[1], b.max[1]),
    Math.max(a.max[2], b.max[2]),
  ];
  return {
    min,
    max,
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
};
/**
 * Scale an authored segment count by `RendererConfig.performance.lod
 * .tessellationFactor`, clamped to a per-factory minimum so degenerate
 * geometry can never be produced. Pass `factor = 1` (the default) to
 * preserve the authored count exactly.
 */
export const applyTessellationFactor = (
  segments: number,
  factor: number | undefined,
  minRequired: number,
): number => {
  const f = factor === undefined ? 1 : factor;
  if (f >= 1) {
    return Math.max(minRequired, segments);
  }
  return Math.max(minRequired, Math.round(segments * f));
};
/** Write one vertex into a Float32Array at the given vertex index. */
const writeVertex = (
  out: Float32Array,
  index: number,
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  u: number,
  v: number,
  tx: number,
  ty: number,
  tz: number,
  tw: number,
): void => {
  const base = index * F32_PER_VERTEX;
  out[base + 0] = px;
  out[base + 1] = py;
  out[base + 2] = pz;
  out[base + 3] = nx;
  out[base + 4] = ny;
  out[base + 5] = nz;
  out[base + 6] = u;
  out[base + 7] = v;
  out[base + 8] = tx;
  out[base + 9] = ty;
  out[base + 10] = tz;
  out[base + 11] = tw;
};

/** Compute a face tangent from edge vectors and UV deltas, returned as [tx,ty,tz,tw]. */
export const computeTangent = (
  e1x: number, e1y: number, e1z: number,
  e2x: number, e2y: number, e2z: number,
  du1: number, dv1: number,
  du2: number, dv2: number,
  nx: number, ny: number, nz: number,
): [number, number, number, number] => {
  const det = du1 * dv2 - du2 * dv1;
  const r = det !== 0 ? 1 / det : 0;
  let tx = (dv2 * e1x - dv1 * e2x) * r;
  let ty = (dv2 * e1y - dv1 * e2y) * r;
  let tz = (dv2 * e1z - dv1 * e2z) * r;
  // Gram–Schmidt orthogonalize
  const dot = tx * nx + ty * ny + tz * nz;
  tx -= dot * nx;
  ty -= dot * ny;
  tz -= dot * nz;
  const len = Math.hypot(tx, ty, tz) || 1;
  tx /= len; ty /= len; tz /= len;
  // Handedness: cross(n, t) should align with bitangent
  const btx = ny * tz - nz * ty;
  const bty = nz * tx - nx * tz;
  const btz = nx * ty - ny * tx;
  const bx = (dv2 * e2x - dv1 * e1x) * r;
  const by = (dv2 * e2y - dv1 * e1y) * r;
  const bz = (dv2 * e2z - dv1 * e1z) * r;
  const w = (btx * bx + bty * by + btz * bz) < 0 ? -1 : 1;
  return [tx, ty, tz, w];
};

// ── Sphere ────────────────────────────────────────────────────────────────────

export type SphereOptions = {
  radius?: number;
  widthSegments?: number;
  heightSegments?: number;
  /**
   * Optional multiplier applied to `widthSegments` and `heightSegments`,
   * typically sourced from `RendererConfig.performance.lod
   * .tessellationFactor`. Default 1.
   */
  tessellationFactor?: number;
};

/**
 * UV-sphere with configurable radial and stack segment counts.
 * Poles are stitched cleanly with deduplicated apex vertices.
 */
export const createSphere = (options: SphereOptions = {}): MeshGeometry => {
  const radius = options.radius ?? 1;
  const widthSegments = applyTessellationFactor(options.widthSegments ?? 32, options.tessellationFactor, 3);
  const heightSegments = applyTessellationFactor(options.heightSegments ?? 16, options.tessellationFactor, 2);

  const vertexCount = (widthSegments + 1) * (heightSegments + 1);
  const indexCount = widthSegments * heightSegments * 6;

  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);

  let vi = 0;
  for (let stack = 0; stack <= heightSegments; stack++) {
    const phi = (stack / heightSegments) * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const v = stack / heightSegments;

    for (let slice = 0; slice <= widthSegments; slice++) {
      const theta = (slice / widthSegments) * Math.PI * 2;
      const sinTheta = Math.sin(theta);
      const cosTheta = Math.cos(theta);

      const nx = sinPhi * cosTheta;
      const ny = cosPhi;
      const nz = sinPhi * sinTheta;

      const u = slice / widthSegments;
      // Tangent along +theta direction
      const tx = -sinTheta;
      const tz = cosTheta;
      writeVertex(vertices, vi++,
        nx * radius, ny * radius, nz * radius,
        nx, ny, nz,
        u, v,
        tx, 0, tz, 1,
      );
    }
  }

  let ii = 0;
  for (let stack = 0; stack < heightSegments; stack++) {
    for (let slice = 0; slice < widthSegments; slice++) {
      const a = stack * (widthSegments + 1) + slice;
      const b = a + (widthSegments + 1);
      indices[ii++] = a; indices[ii++] = b; indices[ii++] = a + 1;
      indices[ii++] = b; indices[ii++] = b + 1; indices[ii++] = a + 1;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
};

// ── Box ───────────────────────────────────────────────────────────────────────

export type BoxOptions = {
  width?: number;
  height?: number;
  depth?: number;
  widthSegments?: number;
  heightSegments?: number;
  depthSegments?: number;
  /** See `SphereOptions.tessellationFactor`. */
  tessellationFactor?: number;
};

type FaceSpec = {
  normal: [number, number, number];
  tangent: [number, number, number];
  bitangent: [number, number, number];
  size: [number, number];
  segments: [number, number];
  offset: [number, number, number];
};

/** Axis-aligned box with per-axis segment control and clean UV mapping per face. */
export const createBox = (options: BoxOptions = {}): MeshGeometry => {
  const w = options.width ?? 1;
  const h = options.height ?? 1;
  const d = options.depth ?? 1;
  const ws = applyTessellationFactor(options.widthSegments ?? 1, options.tessellationFactor, 1);
  const hs = applyTessellationFactor(options.heightSegments ?? 1, options.tessellationFactor, 1);
  const ds = applyTessellationFactor(options.depthSegments ?? 1, options.tessellationFactor, 1);

  const faces: FaceSpec[] = [
    // +X
    { normal: [1, 0, 0], tangent: [0, 0, -1], bitangent: [0, 1, 0], size: [d, h], segments: [ds, hs], offset: [w / 2, 0, 0] },
    // -X
    { normal: [-1, 0, 0], tangent: [0, 0, 1], bitangent: [0, 1, 0], size: [d, h], segments: [ds, hs], offset: [-w / 2, 0, 0] },
    // +Y
    { normal: [0, 1, 0], tangent: [1, 0, 0], bitangent: [0, 0, 1], size: [w, d], segments: [ws, ds], offset: [0, h / 2, 0] },
    // -Y
    { normal: [0, -1, 0], tangent: [1, 0, 0], bitangent: [0, 0, -1], size: [w, d], segments: [ws, ds], offset: [0, -h / 2, 0] },
    // +Z
    { normal: [0, 0, 1], tangent: [1, 0, 0], bitangent: [0, 1, 0], size: [w, h], segments: [ws, hs], offset: [0, 0, d / 2] },
    // -Z
    { normal: [0, 0, -1], tangent: [-1, 0, 0], bitangent: [0, 1, 0], size: [w, h], segments: [ws, hs], offset: [0, 0, -d / 2] },
  ];

  const totalVerts = faces.reduce((acc, f) => acc + (f.segments[0] + 1) * (f.segments[1] + 1), 0);
  const totalIndices = faces.reduce((acc, f) => acc + f.segments[0] * f.segments[1] * 6, 0);

  const vertices = new Float32Array(totalVerts * F32_PER_VERTEX);
  const indices = new Uint32Array(totalIndices);
  let vi = 0;
  let ii = 0;
  let baseIndex = 0;

  for (const face of faces) {
    const [nx, ny, nz] = face.normal;
    const [tx, ty, tz] = face.tangent;
    const [bx, by, bz] = face.bitangent;
    const handedness =
      (ty * bz - tz * by) * nx +
      (tz * bx - tx * bz) * ny +
      (tx * by - ty * bx) * nz;
    const windingMatchesFaceNormal = handedness > 0;
    const [sw, sh] = face.size;
    const [segsU, segsV] = face.segments;
    const [ox, oy, oz] = face.offset;

    for (let j = 0; j <= segsV; j++) {
      for (let i = 0; i <= segsU; i++) {
        const s = i / segsU - 0.5;
        const t = j / segsV - 0.5;
        const px = ox + s * sw * tx + t * sh * bx;
        const py = oy + s * sw * ty + t * sh * by;
        const pz = oz + s * sw * tz + t * sh * bz;
        writeVertex(vertices, vi++, px, py, pz, nx, ny, nz, i / segsU, j / segsV, tx, ty, tz, 1);
      }
    }

    for (let j = 0; j < segsV; j++) {
      for (let i = 0; i < segsU; i++) {
        const a = baseIndex + j * (segsU + 1) + i;
        const b = a + (segsU + 1);
        if (windingMatchesFaceNormal) {
          indices[ii++] = a; indices[ii++] = a + 1; indices[ii++] = b;
          indices[ii++] = b; indices[ii++] = a + 1; indices[ii++] = b + 1;
        } else {
          indices[ii++] = a; indices[ii++] = b; indices[ii++] = a + 1;
          indices[ii++] = b; indices[ii++] = b + 1; indices[ii++] = a + 1;
        }
      }
    }
    baseIndex += (segsU + 1) * (segsV + 1);
  }

  return { vertices, indices, vertexCount: totalVerts, indexCount: totalIndices };
};

// ── Plane ─────────────────────────────────────────────────────────────────────

export type PlaneOptions = {
  width?: number;
  depth?: number;
  widthSegments?: number;
  depthSegments?: number;
  /** See `SphereOptions.tessellationFactor`. */
  tessellationFactor?: number;
};

/** Horizontal plane (XZ) centred at origin, facing +Y. */
export const createPlane = (options: PlaneOptions = {}): MeshGeometry => {
  const w = options.width ?? 1;
  const d = options.depth ?? 1;
  const ws = applyTessellationFactor(options.widthSegments ?? 1, options.tessellationFactor, 1);
  const ds = applyTessellationFactor(options.depthSegments ?? 1, options.tessellationFactor, 1);

  const vertexCount = (ws + 1) * (ds + 1);
  const indexCount = ws * ds * 6;
  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);

  let vi = 0;
  for (let j = 0; j <= ds; j++) {
    for (let i = 0; i <= ws; i++) {
      const px = (i / ws - 0.5) * w;
      const pz = (j / ds - 0.5) * d;
      writeVertex(vertices, vi++, px, 0, pz, 0, 1, 0, i / ws, j / ds, 1, 0, 0, 1);
    }
  }

  let ii = 0;
  for (let j = 0; j < ds; j++) {
    for (let i = 0; i < ws; i++) {
      const a = j * (ws + 1) + i;
      const b = a + (ws + 1);
      indices[ii++] = a; indices[ii++] = b; indices[ii++] = a + 1;
      indices[ii++] = b; indices[ii++] = b + 1; indices[ii++] = a + 1;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
};

// ── Circle ────────────────────────────────────────────────────────────────────

export type CircleOptions = {
  radius?: number;
  radialSegments?: number;
  ringSegments?: number;
  /** See `SphereOptions.tessellationFactor`. */
  tessellationFactor?: number;
};

/** Horizontal circle (XZ) centred at origin, facing +Y. */
export const createCircle = (options: CircleOptions = {}): MeshGeometry => {
  const radius = options.radius ?? 1;
  const radialSegments = applyTessellationFactor(options.radialSegments ?? 64, options.tessellationFactor, 3);
  const ringSegments = applyTessellationFactor(options.ringSegments ?? 32, options.tessellationFactor, 1);

  const vertexCount = 1 + ringSegments * (radialSegments + 1);
  const indexCount = radialSegments * 3 + Math.max(0, ringSegments - 1) * radialSegments * 6;
  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);

  // Center vertex.
  writeVertex(vertices, 0, 0, 0, 0, 0, 1, 0, 0.5, 0.5, 1, 0, 0, 1);

  let vi = 1;
  for (let ring = 1; ring <= ringSegments; ring += 1) {
    const t = ring / ringSegments;
    const r = radius * t;
    for (let slice = 0; slice <= radialSegments; slice += 1) {
      const theta = (slice / radialSegments) * Math.PI * 2;
      const cosTheta = Math.cos(theta);
      const sinTheta = Math.sin(theta);
      const px = cosTheta * r;
      const pz = sinTheta * r;
      const u = px / (radius * 2) + 0.5;
      const v = pz / (radius * 2) + 0.5;
      writeVertex(vertices, vi, px, 0, pz, 0, 1, 0, u, v, 1, 0, 0, 1);
      vi += 1;
    }
  }

  let ii = 0;

  // Inner fan (center to first ring).
  const firstRingStart = 1;
  for (let slice = 0; slice < radialSegments; slice += 1) {
    const curr = firstRingStart + slice;
    const next = curr + 1;
    indices[ii++] = 0;
    indices[ii++] = next;
    indices[ii++] = curr;
  }

  // Ring strips.
  for (let ring = 1; ring < ringSegments; ring += 1) {
    const innerStart = 1 + (ring - 1) * (radialSegments + 1);
    const outerStart = 1 + ring * (radialSegments + 1);
    for (let slice = 0; slice < radialSegments; slice += 1) {
      const innerCurr = innerStart + slice;
      const innerNext = innerCurr + 1;
      const outerCurr = outerStart + slice;
      const outerNext = outerCurr + 1;

      indices[ii++] = innerCurr;
      indices[ii++] = outerCurr;
      indices[ii++] = innerNext;

      indices[ii++] = outerCurr;
      indices[ii++] = outerNext;
      indices[ii++] = innerNext;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
};

// ── Cylinder / Cone ───────────────────────────────────────────────────────────

export type CylinderOptions = {
  /** Radius of the top cap. Set to 0 for a cone (pointed top). Default 1. */
  topRadius?: number;
  /** Radius of the bottom cap. Default 1. */
  bottomRadius?: number;
  height?: number;
  /** Number of sides around the circumference. */
  radialSegments?: number;
  /** Number of segments along the height axis. */
  heightSegments?: number;
  openEnded?: boolean;
  /** See `SphereOptions.tessellationFactor`. */
  tessellationFactor?: number;
};

export type CapsuleOptions = {
  radius?: number;
  height?: number;
  heightSegments?: number;
  radialSegments?: number;
  tessellationFactor?: number;
};

export type ConeOptions = {
  baseRadius?: number;
  peakRadius?: number;
  height?: number;
  heightSegments?: number;
  radialSegments?: number;
  tessellationFactor?: number;
};

export type DomeOptions = {
  radius?: number;
  latitudeSegments?: number;
  longitudeSegments?: number;
  tessellationFactor?: number;
};

export type TorusOptions = {
  tubeRadius?: number;
  ringRadius?: number;
  sectorAngle?: number;
  radialSegments?: number;
  tubularSegments?: number;
  tessellationFactor?: number;
};

/**
 * Cylinder with independent top/bottom cap radii.
 * Setting topRadius = 0 produces a cone.
 * Setting openEnded = true omits the caps.
 */
export const createCylinder = (options: CylinderOptions = {}): MeshGeometry => {
  const topR = options.topRadius ?? 1;
  const botR = options.bottomRadius ?? 1;
  const height = options.height ?? 2;
  const radSeg = applyTessellationFactor(options.radialSegments ?? 32, options.tessellationFactor, 3);
  const hSeg = applyTessellationFactor(options.heightSegments ?? 1, options.tessellationFactor, 1);
  const openEnded = options.openEnded ?? false;

  const capTopVerts = openEnded || topR === 0 ? 0 : radSeg + 1;
  const capBotVerts = openEnded ? 0 : radSeg + 1;
  const sideVerts = (radSeg + 1) * (hSeg + 1);
  const totalVerts = sideVerts + capTopVerts + capBotVerts;

  const capTopTris = openEnded || topR === 0 ? 0 : radSeg;
  const capBotTris = openEnded ? 0 : radSeg;
  const sideTris = radSeg * hSeg * 2;
  const totalIndices = (sideTris + capTopTris + capBotTris) * 3;

  const vertices = new Float32Array(totalVerts * F32_PER_VERTEX);
  const indices = new Uint32Array(totalIndices);
  let vi = 0;
  let ii = 0;

  // Side wall
  const halfH = height / 2;
  const slope = (botR - topR) / height;

  for (let s = 0; s <= hSeg; s++) {
    const t = s / hSeg;
    const y = halfH - t * height;
    const radius = topR + (botR - topR) * t;
    for (let r = 0; r <= radSeg; r++) {
      const theta = (r / radSeg) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const nx = cosT;
      const nz = sinT;
      const nLen = Math.hypot(1, slope);
      writeVertex(vertices, vi++,
        radius * cosT, y, radius * sinT,
        nx / nLen, slope / nLen, nz / nLen,
        r / radSeg, t,
        -sinT, 0, cosT, 1,
      );
    }
  }

  let baseIndex = 0;
  for (let s = 0; s < hSeg; s++) {
    for (let r = 0; r < radSeg; r++) {
      const a = baseIndex + s * (radSeg + 1) + r;
      const b = a + (radSeg + 1);
      indices[ii++] = a; indices[ii++] = a + 1; indices[ii++] = b;
      indices[ii++] = b; indices[ii++] = a + 1; indices[ii++] = b + 1;
    }
  }
  baseIndex += (radSeg + 1) * (hSeg + 1);

  const writeCap = (yPos: number, radius: number, normalY: number): void => {
    if (radius === 0) {
      return;
    }

    const centre = baseIndex;
    writeVertex(vertices, vi++, 0, yPos, 0, 0, normalY, 0, 0.5, 0.5, 1, 0, 0, 1);
    baseIndex += 1;

    const ringStart = baseIndex;

    for (let r = 0; r < radSeg; r++) {
      const theta = (r / radSeg) * Math.PI * 2;
      writeVertex(vertices, vi++,
        radius * Math.cos(theta), yPos, radius * Math.sin(theta),
        0, normalY, 0,
        0.5 + 0.5 * Math.cos(theta), 0.5 + 0.5 * Math.sin(theta),
        1, 0, 0, 1,
      );
    }

    for (let r = 0; r < radSeg; r++) {
      const curr = ringStart + r;
      const next = ringStart + ((r + 1) % radSeg);
      if (normalY > 0) {
        indices[ii++] = centre; indices[ii++] = curr; indices[ii++] = next;
      } else {
        indices[ii++] = centre; indices[ii++] = next; indices[ii++] = curr;
      }
    }
    baseIndex += radSeg;
  };

  if (!openEnded) {
    writeCap(halfH, topR, 1);
    writeCap(-halfH, botR, -1);
  }

  return { vertices, indices, vertexCount: totalVerts, indexCount: totalIndices };
};

export const createCapsule = (options: CapsuleOptions = {}): MeshGeometry => {
  const radius = options.radius ?? 0.3;
  const height = options.height ?? 1;
  const heightSegments = applyTessellationFactor(options.heightSegments ?? 1, options.tessellationFactor, 1);
  const radialSegments = applyTessellationFactor(options.radialSegments ?? 20, options.tessellationFactor, 3);

  const bodyHeight = Math.max(0, height - radius * 2);
  const halfHeight = bodyHeight / 2;
  const capHeight = radius;

  const sideVerts = (radialSegments + 1) * (heightSegments + 1);
  const capVerts = radialSegments * 2 + 2;
  const totalVerts = sideVerts + capVerts;
  const sideTris = radialSegments * heightSegments * 2;
  const capTris = radialSegments * 2;
  const totalIndices = (sideTris + capTris) * 3;

  const vertices = new Float32Array(totalVerts * F32_PER_VERTEX);
  const indices = new Uint32Array(totalIndices);
  let vi = 0;
  let ii = 0;
  let baseIndex = 0;

  for (let s = 0; s <= heightSegments; s++) {
    const t = s / heightSegments;
    const y = -halfHeight + t * bodyHeight;
    for (let r = 0; r <= radialSegments; r++) {
      const theta = (r / radialSegments) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      writeVertex(vertices, vi++, radius * cosT, y, radius * sinT, cosT, 0, sinT, r / radialSegments, t, -sinT, 0, cosT, 1);
    }
  }

  for (let s = 0; s < heightSegments; s++) {
    for (let r = 0; r < radialSegments; r++) {
      const a = baseIndex + s * (radialSegments + 1) + r;
      const b = a + (radialSegments + 1);
      indices[ii++] = a; indices[ii++] = a + 1; indices[ii++] = b;
      indices[ii++] = b; indices[ii++] = a + 1; indices[ii++] = b + 1;
    }
  }
  baseIndex += sideVerts;

  const writeHemisphere = (yPos: number, normalY: number, offset: number): void => {
    const centre = baseIndex + offset;
    writeVertex(vertices, vi++, 0, yPos, 0, 0, normalY, 0, 0.5, 0.5, 1, 0, 0, 1);
    for (let r = 0; r < radialSegments; r++) {
      const theta = (r / radialSegments) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      writeVertex(vertices, vi++, radius * cosT, yPos + normalY * radius * 0.5, radius * sinT, 0, normalY, 0, 0.5 + 0.5 * cosT, 0.5 + 0.5 * sinT, 1, 0, 0, 1);
    }
    for (let r = 0; r < radialSegments; r++) {
      const curr = centre + r + 1;
      const next = centre + ((r + 1) % radialSegments) + 1;
      if (normalY > 0) {
        indices[ii++] = centre; indices[ii++] = curr; indices[ii++] = next;
      } else {
        indices[ii++] = centre; indices[ii++] = next; indices[ii++] = curr;
      }
    }
  };

  writeHemisphere(halfHeight, 1, 0);
  writeHemisphere(-halfHeight, -1, 1);

  return { vertices, indices, vertexCount: totalVerts, indexCount: totalIndices };
};

export const createCone = (options: ConeOptions = {}): MeshGeometry => {
  const baseRadius = options.baseRadius ?? 0.5;
  const peakRadius = options.peakRadius ?? 0;
  const height = options.height ?? 1;
  const heightSegments = applyTessellationFactor(options.heightSegments ?? 5, options.tessellationFactor, 1);
  const radialSegments = applyTessellationFactor(options.radialSegments ?? 18, options.tessellationFactor, 3);

  const sideVerts = (radialSegments + 1) * (heightSegments + 1);
  const capVerts = radialSegments + 1;
  const totalVerts = sideVerts + capVerts + (peakRadius > 0 ? radialSegments + 1 : 0);
  const sideTris = radialSegments * heightSegments * 2;
  const capTris = radialSegments;
  const totalIndices = (sideTris + capTris * 2) * 3;

  const vertices = new Float32Array(totalVerts * F32_PER_VERTEX);
  const indices = new Uint32Array(totalIndices);
  let vi = 0;
  let ii = 0;
  let baseIndex = 0;

  for (let s = 0; s <= heightSegments; s++) {
    const t = s / heightSegments;
    const y = -height / 2 + t * height;
    const radius = baseRadius + (peakRadius - baseRadius) * t;
    for (let r = 0; r <= radialSegments; r++) {
      const theta = (r / radialSegments) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const nx = cosT;
      const nz = sinT;
      const nLen = Math.hypot(1, 0);
      writeVertex(vertices, vi++, radius * cosT, y, radius * sinT, nx / nLen, 0, nz / nLen, r / radialSegments, t, -sinT, 0, cosT, 1);
    }
  }

  for (let s = 0; s < heightSegments; s++) {
    for (let r = 0; r < radialSegments; r++) {
      const a = baseIndex + s * (radialSegments + 1) + r;
      const b = a + (radialSegments + 1);
      indices[ii++] = a; indices[ii++] = a + 1; indices[ii++] = b;
      indices[ii++] = b; indices[ii++] = a + 1; indices[ii++] = b + 1;
    }
  }
  baseIndex += sideVerts;

  const writeCap = (yPos: number, radius: number, normalY: number): void => {
    const centre = baseIndex;
    writeVertex(vertices, vi++, 0, yPos, 0, 0, normalY, 0, 0.5, 0.5, 1, 0, 0, 1);
    baseIndex += 1;
    for (let r = 0; r < radialSegments; r++) {
      const theta = (r / radialSegments) * Math.PI * 2;
      writeVertex(vertices, vi++, radius * Math.cos(theta), yPos, radius * Math.sin(theta), 0, normalY, 0, 0.5 + 0.5 * Math.cos(theta), 0.5 + 0.5 * Math.sin(theta), 1, 0, 0, 1);
    }
    for (let r = 0; r < radialSegments; r++) {
      const curr = centre + 1 + r;
      const next = centre + 1 + ((r + 1) % radialSegments);
      if (normalY > 0) {
        indices[ii++] = centre; indices[ii++] = curr; indices[ii++] = next;
      } else {
        indices[ii++] = centre; indices[ii++] = next; indices[ii++] = curr;
      }
    }
  };

  writeCap(-height / 2, baseRadius, -1);
  if (peakRadius > 0) {
    writeCap(height / 2, peakRadius, 1);
  }

  return { vertices, indices, vertexCount: totalVerts, indexCount: totalIndices };
};

export const createDome = (options: DomeOptions = {}): MeshGeometry => {
  const radius = options.radius ?? 0.5;
  const latitudeSegments = applyTessellationFactor(options.latitudeSegments ?? 16, options.tessellationFactor, 1);
  const longitudeSegments = applyTessellationFactor(options.longitudeSegments ?? 16, options.tessellationFactor, 3);

  const vertexCount = (latitudeSegments + 1) * (longitudeSegments + 1);
  const indexCount = latitudeSegments * longitudeSegments * 6;
  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);
  let vi = 0;
  let ii = 0;

  for (let lat = 0; lat <= latitudeSegments; lat++) {
    const phi = (lat / latitudeSegments) * Math.PI / 2;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let lon = 0; lon <= longitudeSegments; lon++) {
      const theta = (lon / longitudeSegments) * Math.PI * 2;
      const sinTheta = Math.sin(theta);
      const cosTheta = Math.cos(theta);
      const x = sinPhi * cosTheta;
      const z = sinPhi * sinTheta;
      const y = cosPhi;
      const nx = x;
      const nz = z;
      const ny = y;
      const u = lon / longitudeSegments;
      const v = lat / latitudeSegments;
      writeVertex(vertices, vi++, x * radius, y * radius, z * radius, nx, ny, nz, u, v, -sinTheta, 0, cosTheta, 1);
    }
  }

  for (let lat = 0; lat < latitudeSegments; lat++) {
    for (let lon = 0; lon < longitudeSegments; lon++) {
      const a = lat * (longitudeSegments + 1) + lon;
      const b = a + 1;
      const c = a + (longitudeSegments + 1);
      const d = c + 1;
      indices[ii++] = a; indices[ii++] = c; indices[ii++] = b;
      indices[ii++] = b; indices[ii++] = c; indices[ii++] = d;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
};

export const createTorus = (options: TorusOptions = {}): MeshGeometry => {
  const tubeRadius = options.tubeRadius ?? 0.2;
  const ringRadius = options.ringRadius ?? 0.3;
  const sectorAngle = ((options.sectorAngle ?? 360) * Math.PI) / 180;
  const radialSegments = applyTessellationFactor(options.radialSegments ?? 30, options.tessellationFactor, 3);
  const tubularSegments = applyTessellationFactor(options.tubularSegments ?? 20, options.tessellationFactor, 3);

  const vertexCount = (radialSegments + 1) * (tubularSegments + 1);
  const indexCount = radialSegments * tubularSegments * 6;
  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);
  let vi = 0;
  let ii = 0;

  for (let i = 0; i <= tubularSegments; i++) {
    for (let j = 0; j <= radialSegments; j++) {
      const ringTheta = (j / radialSegments) * sectorAngle;
      const tubeTheta = (i / tubularSegments) * Math.PI * 2;
      const cosRing = Math.cos(ringTheta);
      const sinRing = Math.sin(ringTheta);
      const cosTube = Math.cos(tubeTheta);
      const sinTube = Math.sin(tubeTheta);

      const px = cosRing * (ringRadius + tubeRadius * cosTube);
      const py = sinTube * tubeRadius;
      const pz = sinRing * (ringRadius + tubeRadius * cosTube);

      const nx = cosRing * cosTube;
      const ny = sinTube;
      const nz = sinRing * cosTube;
      const u = i / tubularSegments;
      const v = 1 - j / radialSegments;

      writeVertex(vertices, vi++, px, py, pz, nx, ny, nz, u, v, -sinTube, 0, cosTube, 1);
    }
  }

  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * (radialSegments + 1) + j;
      const b = a + 1;
      const c = a + (radialSegments + 1);
      const d = c + 1;
      indices[ii++] = a; indices[ii++] = c; indices[ii++] = b;
      indices[ii++] = b; indices[ii++] = c; indices[ii++] = d;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
};
