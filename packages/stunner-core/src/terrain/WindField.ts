export type WindFieldOptions = {
  /** World-space terrain extent along X. Wind data covers `[-width/2, +width/2]`. */
  width: number;
  /** World-space terrain extent along Z. Wind data covers `[-depth/2, +depth/2]`. */
  depth: number;
  /**
   * Grid resolution along each axis. Higher = more spatial wind variation
   * but more memory. Defaults to `64` (a 64×64 "texture").
   */
  resolution?: number;
  /**
   * Average wind direction `[dx, dz]`. Per-cell directions are perturbed
   * around this vector. Defaults to `[1, 0]` (wind blowing along +X).
   */
  baseDirection?: [number, number];
  /**
   * Average wind strength multiplier. Per-cell strength is `baseStrength`
   * scaled by a low-frequency noise. Defaults to `1`.
   */
  baseStrength?: number;
  /**
   * Speed of the global gust pulse used to animate the field. Defaults to
   * `0.7` (cycles per second). Set to `0` for static wind.
   */
  gustSpeed?: number;
  /**
   * 0..1 amplitude of the gust pulse on top of the static field. Defaults
   * to `0.6` (a 60% peak modulation).
   */
  gustAmplitude?: number;
  /** Optional deterministic seed for the noise hash. Defaults to `1`. */
  seed?: number;
};

export type WindSample = {
  /** World-space wind vector along X (already scaled by current strength). */
  dx: number;
  /** World-space wind vector along Z (already scaled by current strength). */
  dz: number;
  /** Magnitude of the wind vector at this point. */
  strength: number;
};

export type WindField = {
  width: number;
  depth: number;
  resolution: number;
  /**
   * Sample the wind at world-space `(x, z)` and time `t` (seconds).
   * Coordinates outside the field footprint are clamped to the edge.
   */
  sample: (x: number, z: number, t: number) => WindSample;
};

/**
 * Build a small "wind texture" (CPU-resident grid of vec3 records) covering
 * the same XZ footprint as a terrain. Each cell stores
 * `(dirX, dirZ, baseStrength)`; a global gust pulse modulates strength over
 * time at sample time.
 *
 * The field is intentionally cheap: 64×64 by default ≈ 16 KB of f32 data,
 * built once at construction. Sampling does a bilinear lookup followed by a
 * couple of sin() calls — fast enough to call once per grass blade per
 * frame for tens of thousands of blades.
 *
 * The data layout mirrors what a future shader-side wind texture would
 * consume, so callers can later upload `data` to a 2D texture and read it
 * the same way in WGSL/GLSL with no semantic change.
 */
export const createWindField = (options: WindFieldOptions): WindField => {
  const width = options.width;
  const depth = options.depth;
  const resolution = Math.max(2, Math.floor(options.resolution ?? 64));
  const baseDir = options.baseDirection ?? [1, 0];
  const baseStrength = options.baseStrength ?? 1;
  const gustSpeed = options.gustSpeed ?? 0.7;
  const gustAmplitude = Math.max(0, Math.min(1, options.gustAmplitude ?? 0.6));
  const seed = options.seed ?? 1;

  // Normalise base direction so per-cell perturbations operate on a unit
  // baseline; the per-cell strength factor decides the final magnitude.
  const baseLen = Math.hypot(baseDir[0], baseDir[1]) || 1;
  const baseDx = baseDir[0] / baseLen;
  const baseDz = baseDir[1] / baseLen;

  // Three channels per cell: dirX, dirZ, strengthScale.
  const data = new Float32Array(resolution * resolution * 3);
  for (let j = 0; j < resolution; j += 1) {
    for (let i = 0; i < resolution; i += 1) {
      // Two independent hashes drive the per-cell direction wobble and the
      // strength scale; smoothing across neighbours would give a nicer field
      // but a single hash with a few harmonics is enough for "basic".
      const hDir = hash2(i, j, seed);
      const hStr = hash2(i + 137, j + 53, seed);
      const swirl = (hDir - 0.5) * 0.6; // ±0.3 rad ≈ ±17° wobble
      const cs = Math.cos(swirl);
      const sn = Math.sin(swirl);
      const dx = baseDx * cs - baseDz * sn;
      const dz = baseDx * sn + baseDz * cs;
      // Strength scale in [0.4, 1.4].
      const strength = baseStrength * (0.4 + hStr);
      const o = (j * resolution + i) * 3;
      data[o + 0] = dx;
      data[o + 1] = dz;
      data[o + 2] = strength;
    }
  }

  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const cellsX = resolution - 1;
  const cellsZ = resolution - 1;

  const cellAt = (i: number, j: number, k: number): number => {
    const ci = i < 0 ? 0 : i > resolution - 1 ? resolution - 1 : i;
    const cj = j < 0 ? 0 : j > resolution - 1 ? resolution - 1 : j;
    return data[(cj * resolution + ci) * 3 + k] ?? 0;
  };

  return {
    width,
    depth,
    resolution,
    sample: (x: number, z: number, t: number): WindSample => {
      const u = ((x + halfW) / width) * cellsX;
      const v = ((z + halfD) / depth) * cellsZ;
      const i0 = Math.floor(u);
      const j0 = Math.floor(v);
      const tx = u - i0;
      const tz = v - j0;
      // Bilinear sample of (dirX, dirZ, strengthScale).
      let dx = bilerp(cellAt(i0, j0, 0), cellAt(i0 + 1, j0, 0), cellAt(i0, j0 + 1, 0), cellAt(i0 + 1, j0 + 1, 0), tx, tz);
      let dz = bilerp(cellAt(i0, j0, 1), cellAt(i0 + 1, j0, 1), cellAt(i0, j0 + 1, 1), cellAt(i0 + 1, j0 + 1, 1), tx, tz);
      const strScale = bilerp(cellAt(i0, j0, 2), cellAt(i0 + 1, j0, 2), cellAt(i0, j0 + 1, 2), cellAt(i0 + 1, j0 + 1, 2), tx, tz);
      // Gust pulse: a low-frequency wave moving across the field along the
      // base direction. Phase is the world-space distance projected on the
      // base direction divided by a "wavelength" comparable to the field.
      const wavelength = Math.max(width, depth) * 0.45;
      const phase = (x * baseDx + z * baseDz) / wavelength;
      const pulse = 1 + gustAmplitude * Math.sin(phase * Math.PI * 2 - t * gustSpeed * Math.PI * 2);
      const strength = Math.max(0, strScale * pulse);
      // Normalise direction then re-scale by strength so callers get a
      // ready-to-use force vector.
      const dirLen = Math.hypot(dx, dz) || 1;
      dx = (dx / dirLen) * strength;
      dz = (dz / dirLen) * strength;
      return { dx, dz, strength };
    },
  };
};

const hash2 = (i: number, j: number, seed: number): number => {
  // Cheap deterministic hash → [0, 1).
  let h = (i * 374761393 + j * 668265263 + seed * 2147483647) >>> 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h % 1000003) / 1000003;
};

const bilerp = (
  v00: number, v10: number, v01: number, v11: number,
  tx: number, tz: number,
): number => {
  const v0 = v00 + (v10 - v00) * tx;
  const v1 = v01 + (v11 - v01) * tx;
  return v0 + (v1 - v0) * tz;
};
