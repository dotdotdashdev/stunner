// Water material tunables. Deliberately separate from `PbrMaterial`: water is
// a dynamic system (animated displacement, screen-space refraction, sky-
// dependent reflection) whose shading model is fundamentally different from
// the deferred-PBR path used for static models. Modellers don't author water;
// it's procedural, so there's no shared semantics worth unifying.

export type WaterMaterial = {
  /** Display name, used for debugging. */
  name: string;
  /**
   * Sub-surface tint applied to the refracted scene at large view distances /
   * grazing angles. Linear-space RGB.
   */
  deepColor: [number, number, number];
  /**
   * Sub-surface tint applied to the refracted scene when looking straight
   * down (small water depth, surface normal aligned with view). Linear RGB.
   */
  shallowColor: [number, number, number];
  /**
   * Schlick F0 for the air → water interface. Physically ~0.02; raise for a
   * stylised "shinier" surface.
   */
  fresnelF0: number;
  /**
   * Multiplier on the Fresnel-mixed reflection contribution. 1 = physically
   * correct; lower for a "calmer" look that lets the refracted scene through
   * even at grazing angles.
   */
  reflectionStrength: number;
  /**
   * Strength of screen-space UV displacement applied when sampling the scene
   * behind the surface. In pixels at 1m view distance; scaled by 1/clip.w in
   * the shader so distant water doesn't shimmer.
   */
  refractionStrength: number;
  /**
   * Tightness of the direct-sun specular highlight on the water surface.
   * Higher = smaller, sharper highlight. The blog post uses 720.
   */
  specularExponent: number;
  /**
   * Brightness multiplier for the direct-sun specular highlight. The blog
   * post uses 210; tone down for non-HDR pipelines.
   */
  specularIntensity: number;
  /**
   * Tint multiplier applied to the procedural-sky reflection sample. Useful
   * for biasing toward a colder/warmer reflection without retuning the sky.
   */
  reflectionTint: [number, number, number];
};

/** Default water material. */
export const createDefaultWaterMaterial = (
  overrides: Partial<WaterMaterial> = {},
): WaterMaterial => ({
  name: 'water',
  // Roughly matches the blog post's deep-ocean tint after gamma compensation.
  deepColor: [0.012, 0.06, 0.09],
  shallowColor: [0.18, 0.36, 0.34],
  fresnelF0: 0.02,
  reflectionStrength: 1,
  refractionStrength: 18,
  specularExponent: 720,
  specularIntensity: 6,
  reflectionTint: [1, 1, 1],
  ...overrides,
});
