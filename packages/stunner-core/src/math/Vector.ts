export type Vec3 = [number, number, number];

const EPSILON = 1e-6;

export const normalize = (value: Vec3): Vec3 => {
  const length = Math.hypot(value[0], value[1], value[2]);
  if (length < EPSILON) {
    return [0, 0, 0];
  }
  return [value[0] / length, value[1] / length, value[2] / length];
};

export const dot = (a: Vec3, b: Vec3): number => {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
};

export const cross = (a: Vec3, b: Vec3): Vec3 => {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
};

export const scale = (v: Vec3, s: number): Vec3 => {
  return [v[0] * s, v[1] * s, v[2] * s];
};

export const add = (a: Vec3, b: Vec3): Vec3 => {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
};

export const subtract = (a: Vec3, b: Vec3): Vec3 => {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
};