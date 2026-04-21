// Xformable evaluation — applies `xformOpOrder` to produce a 4x4 column-major
// world-relative matrix per prim per time.
//
// USD spec §UsdGeom/Xformable. Op naming: `xformOp:<type>[:suffix]`. The
// `xformOpOrder` token array enumerates ops in application order (left-to-
// right post-multiply). A '!resetXformStack!' sentinel resets the parent
// transform; in our flat per-prim implementation we just signal the caller.

import type { Stage } from '../Stage';
import type { ComposedPrim } from '../compose/PrimIndex';
import { asNumber, asTuple, getAttr } from './Values';

export type Mat4 = Float32Array;

const TAU = Math.PI * 2;
const DEG2RAD = Math.PI / 180;

const identity = (): Mat4 => {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
};

const multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r]
        = a[0 * 4 + r]! * b[c * 4 + 0]!
        + a[1 * 4 + r]! * b[c * 4 + 1]!
        + a[2 * 4 + r]! * b[c * 4 + 2]!
        + a[3 * 4 + r]! * b[c * 4 + 3]!;
    }
  }
  return out;
};

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

const scale3 = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[0] = x; m[5] = y; m[10] = z;
  return m;
};

const rotX = (rad: number): Mat4 => {
  const m = identity();
  const c = Math.cos(rad), s = Math.sin(rad);
  m[5] = c; m[6] = s;
  m[9] = -s; m[10] = c;
  return m;
};

const rotY = (rad: number): Mat4 => {
  const m = identity();
  const c = Math.cos(rad), s = Math.sin(rad);
  m[0] = c; m[2] = -s;
  m[8] = s; m[10] = c;
  return m;
};

const rotZ = (rad: number): Mat4 => {
  const m = identity();
  const c = Math.cos(rad), s = Math.sin(rad);
  m[0] = c; m[1] = s;
  m[4] = -s; m[5] = c;
  return m;
};

/** Quaternion (x,y,z,w) → 4x4 matrix. */
const quatToMat = (x: number, y: number, z: number, w: number): Mat4 => {
  const m = identity();
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  m[0] = 1 - 2 * (yy + zz);
  m[1] = 2 * (xy + wz);
  m[2] = 2 * (xz - wy);
  m[4] = 2 * (xy - wz);
  m[5] = 1 - 2 * (xx + zz);
  m[6] = 2 * (yz + wx);
  m[8] = 2 * (xz + wy);
  m[9] = 2 * (yz - wx);
  m[10] = 1 - 2 * (xx + yy);
  return m;
};

const eulerOpToMat = (op: string, x: number, y: number, z: number): Mat4 => {
  const order = op.toUpperCase();
  const Rx = rotX(x), Ry = rotY(y), Rz = rotZ(z);
  // Map op letters to matrices in order, multiplying left-to-right.
  let result = identity();
  for (const ch of order) {
    if (ch === 'X') result = multiply(result, Rx);
    else if (ch === 'Y') result = multiply(result, Ry);
    else if (ch === 'Z') result = multiply(result, Rz);
  }
  return result;
};

const transpose = (m: Mat4): Mat4 => {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r += 1) for (let c = 0; c < 4; c += 1) out[c * 4 + r] = m[r * 4 + c]!;
  return out;
};

const inverse = (m: Mat4): Mat4 => {
  // General 4x4 inverse — used for !invert! ops.
  const a = m;
  const inv = new Float32Array(16);
  inv[0] = a[5]! * a[10]! * a[15]! - a[5]! * a[11]! * a[14]! - a[9]! * a[6]! * a[15]! + a[9]! * a[7]! * a[14]! + a[13]! * a[6]! * a[11]! - a[13]! * a[7]! * a[10]!;
  inv[4] = -a[4]! * a[10]! * a[15]! + a[4]! * a[11]! * a[14]! + a[8]! * a[6]! * a[15]! - a[8]! * a[7]! * a[14]! - a[12]! * a[6]! * a[11]! + a[12]! * a[7]! * a[10]!;
  inv[8] = a[4]! * a[9]! * a[15]! - a[4]! * a[11]! * a[13]! - a[8]! * a[5]! * a[15]! + a[8]! * a[7]! * a[13]! + a[12]! * a[5]! * a[11]! - a[12]! * a[7]! * a[9]!;
  inv[12] = -a[4]! * a[9]! * a[14]! + a[4]! * a[10]! * a[13]! + a[8]! * a[5]! * a[14]! - a[8]! * a[6]! * a[13]! - a[12]! * a[5]! * a[10]! + a[12]! * a[6]! * a[9]!;
  inv[1] = -a[1]! * a[10]! * a[15]! + a[1]! * a[11]! * a[14]! + a[9]! * a[2]! * a[15]! - a[9]! * a[3]! * a[14]! - a[13]! * a[2]! * a[11]! + a[13]! * a[3]! * a[10]!;
  inv[5] = a[0]! * a[10]! * a[15]! - a[0]! * a[11]! * a[14]! - a[8]! * a[2]! * a[15]! + a[8]! * a[3]! * a[14]! + a[12]! * a[2]! * a[11]! - a[12]! * a[3]! * a[10]!;
  inv[9] = -a[0]! * a[9]! * a[15]! + a[0]! * a[11]! * a[13]! + a[8]! * a[1]! * a[15]! - a[8]! * a[3]! * a[13]! - a[12]! * a[1]! * a[11]! + a[12]! * a[3]! * a[9]!;
  inv[13] = a[0]! * a[9]! * a[14]! - a[0]! * a[10]! * a[13]! - a[8]! * a[1]! * a[14]! + a[8]! * a[2]! * a[13]! + a[12]! * a[1]! * a[10]! - a[12]! * a[2]! * a[9]!;
  inv[2] = a[1]! * a[6]! * a[15]! - a[1]! * a[7]! * a[14]! - a[5]! * a[2]! * a[15]! + a[5]! * a[3]! * a[14]! + a[13]! * a[2]! * a[7]! - a[13]! * a[3]! * a[6]!;
  inv[6] = -a[0]! * a[6]! * a[15]! + a[0]! * a[7]! * a[14]! + a[4]! * a[2]! * a[15]! - a[4]! * a[3]! * a[14]! - a[12]! * a[2]! * a[7]! + a[12]! * a[3]! * a[6]!;
  inv[10] = a[0]! * a[5]! * a[15]! - a[0]! * a[7]! * a[13]! - a[4]! * a[1]! * a[15]! + a[4]! * a[3]! * a[13]! + a[12]! * a[1]! * a[7]! - a[12]! * a[3]! * a[5]!;
  inv[14] = -a[0]! * a[5]! * a[14]! + a[0]! * a[6]! * a[13]! + a[4]! * a[1]! * a[14]! - a[4]! * a[2]! * a[13]! - a[12]! * a[1]! * a[6]! + a[12]! * a[2]! * a[5]!;
  inv[3] = -a[1]! * a[6]! * a[11]! + a[1]! * a[7]! * a[10]! + a[5]! * a[2]! * a[11]! - a[5]! * a[3]! * a[10]! - a[9]! * a[2]! * a[7]! + a[9]! * a[3]! * a[6]!;
  inv[7] = a[0]! * a[6]! * a[11]! - a[0]! * a[7]! * a[10]! - a[4]! * a[2]! * a[11]! + a[4]! * a[3]! * a[10]! + a[8]! * a[2]! * a[7]! - a[8]! * a[3]! * a[6]!;
  inv[11] = -a[0]! * a[5]! * a[11]! + a[0]! * a[7]! * a[9]! + a[4]! * a[1]! * a[11]! - a[4]! * a[3]! * a[9]! - a[8]! * a[1]! * a[7]! + a[8]! * a[3]! * a[5]!;
  inv[15] = a[0]! * a[5]! * a[10]! - a[0]! * a[6]! * a[9]! - a[4]! * a[1]! * a[10]! + a[4]! * a[2]! * a[9]! + a[8]! * a[1]! * a[6]! - a[8]! * a[2]! * a[5]!;
  let det = a[0]! * inv[0]! + a[1]! * inv[4]! + a[2]! * inv[8]! + a[3]! * inv[12]!;
  if (det === 0) return identity();
  det = 1 / det;
  for (let i = 0; i < 16; i += 1) inv[i] = inv[i]! * det;
  return inv;
};

const ROTATE_EULER_OPS = new Set(['rotateXYZ', 'rotateXZY', 'rotateYXZ', 'rotateYZX', 'rotateZXY', 'rotateZYX']);

/**
 * Evaluate a single op `xformOp:<type>[:suffix]` on `prim` at `time`.
 * Returns identity for unknown ops.
 */
const evalOp = (
  stage: Stage,
  prim: ComposedPrim,
  opName: string,
  time?: number,
): Mat4 => {
  const inverted = opName.endsWith('!invert!');
  const cleanName = inverted ? opName.slice(0, -'!invert!'.length).replace(/!$/, '') : opName;
  const parts = cleanName.split(':');
  // parts[0] = 'xformOp', parts[1] = op type, parts[2..] = suffix (ignored)
  const op = parts[1] ?? '';
  const v = getAttr(stage, prim, cleanName, time);
  let m: Mat4 = identity();
  switch (op) {
    case 'translate': {
      const t = asTuple(v);
      if (t && t.length >= 3) m = translation(t[0]!, t[1]!, t[2]!);
      break;
    }
    case 'scale': {
      const t = asTuple(v);
      if (t && t.length >= 3) m = scale3(t[0]!, t[1]!, t[2]!);
      break;
    }
    case 'rotateX':
    case 'rotateY':
    case 'rotateZ': {
      const n = asNumber(v);
      if (n !== undefined) {
        const r = n * DEG2RAD;
        m = op === 'rotateX' ? rotX(r) : op === 'rotateY' ? rotY(r) : rotZ(r);
      }
      break;
    }
    default: {
      if (ROTATE_EULER_OPS.has(op)) {
        const t = asTuple(v);
        if (t && t.length >= 3) {
          m = eulerOpToMat(op.slice('rotate'.length), t[0]! * DEG2RAD, t[1]! * DEG2RAD, t[2]! * DEG2RAD);
        }
        break;
      }
      if (op === 'orient') {
        const t = asTuple(v);
        if (t && t.length >= 4) {
          // USD quat layout is (w, x, y, z).
          m = quatToMat(t[1]!, t[2]!, t[3]!, t[0]!);
        }
        break;
      }
      if (op === 'transform') {
        const t = asTuple(v);
        if (t && t.length === 16) {
          // USD `matrix4d` stores its 16 doubles row-major using the
          // row-vector convention (v' = v * M). The bit-identical array
          // interpreted as column-major already represents the equivalent
          // column-vector matrix (M_cv * v_cv) for the same geometric
          // transformation, because (v * M)^T = M^T * v^T and the
          // row-major→column-major reinterpretation IS the transpose.
          // So we copy verbatim — no swap. (Earlier code transposed here,
          // which contaminated the W-row with translation and exploded
          // every nested xform chain.)
          const cm = new Float32Array(16);
          for (let i = 0; i < 16; i += 1) cm[i] = t[i]!;
          m = cm;
        }
        break;
      }
      // Unknown op (rotateAxisAngle, etc.) — leave identity.
    }
  }
  if (inverted) m = inverse(m);
  // Suppress unused warnings for `transpose`/`TAU` (we keep them as utilities).
  void transpose; void TAU;
  return m;
};

/**
 * Build the local 4x4 transform of `prim` at `time`. If the prim has no xform
 * ops, returns identity. `xformOpOrder` overrides single-op shortcuts.
 */
export const evaluateXformable = (
  stage: Stage,
  prim: ComposedPrim,
  time?: number,
): Mat4 => {
  const orderProp = prim.properties.get('xformOpOrder');
  if (!orderProp || orderProp.kind !== 'attribute') {
    // Fallback: detect a `transform` matrix attribute.
    const t = getAttr(stage, prim, 'xformOp:transform', time);
    if (t) {
      const arr = asTuple(t);
      if (arr && arr.length === 16) {
        // See the matching note in `evalOp`: USD's row-major + row-vector
        // layout is bit-identical to the column-major + column-vector
        // representation of the same transform. No swap.
        const cm = new Float32Array(16);
        for (let i = 0; i < 16; i += 1) cm[i] = arr[i]!;
        return cm;
      }
    }
    return identity();
  }
  const orderVal = stage.resolveAttribute(prim.path, 'xformOpOrder', time);
  if (!orderVal || (orderVal.type !== 'token[]' && orderVal.type !== 'string[]')) return identity();
  const order = (orderVal as { value: string[] }).value;
  let m = identity();
  for (const opName of order) {
    if (opName === '!resetXformStack!') {
      // Reset is handled by the caller (we drop accumulated parent transform).
      m = identity();
      continue;
    }
    m = multiply(m, evalOp(stage, prim, opName, time));
  }
  return m;
};

/**
 * Returns true when `prim`'s xformOpOrder begins with `!resetXformStack!`.
 * Callers should treat this prim's local transform as world-rooted.
 */
export const xformResetsStack = (
  stage: Stage,
  prim: ComposedPrim,
  time?: number,
): boolean => {
  const orderVal = stage.resolveAttribute(prim.path, 'xformOpOrder', time);
  if (!orderVal || (orderVal.type !== 'token[]' && orderVal.type !== 'string[]')) return false;
  const arr = (orderVal as { value: string[] }).value;
  return arr.length > 0 && arr[0] === '!resetXformStack!';
};
