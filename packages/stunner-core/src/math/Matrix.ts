import type { Vec3 } from '../math/Vector';

export type Mat4 = Float32Array;

export const mat4Identity = (): Mat4 => {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
};

export const mat4Multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
};

export const mat4Translation = (x: number, y: number, z: number): Mat4 => {
  const m = mat4Identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

export const mat4Scale = (sx: number, sy: number, sz: number): Mat4 => {
  const m = mat4Identity();
  m[0] = sx; m[5] = sy; m[10] = sz;
  return m;
};

export const mat4ScaleUniform = (s: number): Mat4 => {
  const m = mat4Identity();
  m[0] = s; m[5] = s; m[10] = s;
  return m;
};

export const mat4RotationY = (radians: number): Mat4 => {
  const m = mat4Identity();
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  m[0] = c; m[2] = s;
  m[8] = -s; m[10] = c;
  return m;
};

export const mat4RotationX = (radians: number): Mat4 => {
  const m = mat4Identity();
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  m[5] = c; m[6] = -s;
  m[9] = s; m[10] = c;
  return m;
};

export const mat4RotationZ = (radians: number): Mat4 => {
  const m = mat4Identity();
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  m[0] = c; m[1] = -s;
  m[4] = s; m[5] = c;
  return m;
};

export const multiplyMat4 = (out: Mat4, a: Mat4, b: Mat4): void => {
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[column * 4 + row] =
        a[0 * 4 + row] * b[column * 4 + 0] +
        a[1 * 4 + row] * b[column * 4 + 1] +
        a[2 * 4 + row] * b[column * 4 + 2] +
        a[3 * 4 + row] * b[column * 4 + 3];
    }
  }
};

export const transformPointMat4 = (matrix: Mat4, point: Vec3): [number, number, number, number] => {
  const x = point[0];
  const y = point[1];
  const z = point[2];
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15],
  ];
};

// Rotate a direction vector (w = 0) by a column-major 4x4 matrix, ignoring
// translation.
export const rotateVec3ByMat4 = (m: Mat4, v: [number, number, number]): [number, number, number] => {
  const [x, y, z] = v;
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
};
