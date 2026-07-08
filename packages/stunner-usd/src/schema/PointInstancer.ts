// PointInstancer — UsdGeomPointInstancer → SceneInstancedMesh per prototype.
//
// We read positions, orientations (quat), scales (vec3), and protoIndices,
// then build a per-prototype matrix list. Each prototype path is dereferenced
// via `prototypes` relationship targets; the caller resolves each prototype
// to a (geometry, material) pair via the standard mesh/binding pipeline and
// passes them in.

import type { Stage } from '../Stage';
import type { ComposedPrim } from '../compose/PrimIndex';
import type { Mat4 as CoreMat4 } from '@dotdotdash/stunner-core';
import { asFloat32Array, asUint32Array, getAttr } from './Values';

const identity4 = (): CoreMat4 => {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
};

const composeTRS = (
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number, qw: number,
  sx: number, sy: number, sz: number,
): CoreMat4 => {
  const out = new Float32Array(16);
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz;
  const wx = qw * qx, wy = qw * qy, wz = qw * qz;
  out[0] = (1 - 2 * (yy + zz)) * sx;
  out[1] = (2 * (xy + wz)) * sx;
  out[2] = (2 * (xz - wy)) * sx;
  out[4] = (2 * (xy - wz)) * sy;
  out[5] = (1 - 2 * (xx + zz)) * sy;
  out[6] = (2 * (yz + wx)) * sy;
  out[8] = (2 * (xz + wy)) * sz;
  out[9] = (2 * (yz - wx)) * sz;
  out[10] = (1 - 2 * (xx + yy)) * sz;
  out[12] = px; out[13] = py; out[14] = pz;
  out[15] = 1;
  return out;
};

export type PointInstancerInstances = {
  /** Index into the `prototypes` array. */
  protoIndex: number;
  transform: CoreMat4;
};

/**
 * Read a UsdGeomPointInstancer prim and return one transform list per
 * prototype path (in the order the `prototypes` relationship lists them).
 */
export const readPointInstancer = (
  stage: Stage,
  prim: ComposedPrim,
  time?: number,
): { prototypePaths: string[]; perPrototype: CoreMat4[][] } | undefined => {
  const positions = asFloat32Array(getAttr(stage, prim, 'positions', time));
  const protoIndicesRaw = asUint32Array(getAttr(stage, prim, 'protoIndices', time));
  if (!positions || !protoIndicesRaw) return undefined;
  const orientations = asFloat32Array(getAttr(stage, prim, 'orientations', time));
  const scales = asFloat32Array(getAttr(stage, prim, 'scales', time));
  const protosRel = prim.properties.get('prototypes');
  if (!protosRel || protosRel.kind !== 'relationship' || !protosRel.targets) return undefined;
  const prototypePaths = [...protosRel.targets];
  const perPrototype: CoreMat4[][] = prototypePaths.map(() => []);

  const count = Math.min(
    Math.floor(positions.length / 3),
    protoIndicesRaw.length,
  );

  for (let i = 0; i < count; i += 1) {
    const protoIdx = protoIndicesRaw[i]!;
    if (protoIdx >= prototypePaths.length) continue;
    const px = positions[i * 3] ?? 0;
    const py = positions[i * 3 + 1] ?? 0;
    const pz = positions[i * 3 + 2] ?? 0;
    let qw = 1, qx = 0, qy = 0, qz = 0;
    if (orientations) {
      // USD quat order is (w, x, y, z); halfs upcast.
      qw = orientations[i * 4] ?? 1;
      qx = orientations[i * 4 + 1] ?? 0;
      qy = orientations[i * 4 + 2] ?? 0;
      qz = orientations[i * 4 + 3] ?? 0;
    }
    let sx = 1, sy = 1, sz = 1;
    if (scales) {
      sx = scales[i * 3] ?? 1;
      sy = scales[i * 3 + 1] ?? 1;
      sz = scales[i * 3 + 2] ?? 1;
    }
    perPrototype[protoIdx]!.push(composeTRS(px, py, pz, qx, qy, qz, qw, sx, sy, sz));
  }

  void identity4;
  return { prototypePaths, perPrototype };
};
