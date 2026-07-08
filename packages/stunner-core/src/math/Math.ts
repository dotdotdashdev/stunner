export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

export const hash = (x: number, z: number): number => {
  const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return h - Math.floor(h);
};

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;