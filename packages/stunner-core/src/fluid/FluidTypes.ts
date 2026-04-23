// Fluid material tunables. Deliberately separate from `PbrMaterial`: fluid is
// a dynamic system (animated displacement, screen-space refraction, sky-
// dependent reflection) whose shading model is fundamentally different from
// the deferred-PBR path used for static models. Modellers don't author fluid;
// it's procedural, so there's no shared semantics worth unifying.

export type FluidMaterial = {
  /** Display name, used for debugging. */
  name: string;
  /**
   * Sub-surface tint applied to the refracted scene at large view distances /
   * grazing angles. Linear-space RGB.
   */
  deepColor: [number, number, number];
  /**
   * Sub-surface tint applied to the refracted scene when looking straight
   * down (small fluid depth, surface normal aligned with view). Linear RGB.
   */
  shallowColor: [number, number, number];
  /**
   * Schlick F0 for the air → fluid interface. Physically ~0.02; raise for a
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
   * the shader so distant fluid doesn't shimmer.
   */
  refractionStrength: number;
  /**
   * Tightness of the direct-sun specular highlight on the fluid surface.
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
  /**
   * Strength of subsurface-scattering wrap-light contribution on wave
   * crests. 0 = no SSS; 1 = strong backlit green tint when the sun is
   * behind the wave.
   */
  sssStrength: number;
  /**
   * Linear RGB tint for the SSS contribution. Defaults to a slightly
   * green-tinted shallow colour for an underwater-thinness look.
   */
  sssColor: [number, number, number];
  /**
   * Strength of depth-edge foam (where fluid meets terrain). 0 = no foam;
   * 1 = full white at the shoreline. Combined with `foamThickness`.
   */
  foamStrength: number;
  /**
   * Distance in metres over which the depth-edge foam fades from full
   * white (fluid depth = 0) to zero. Larger = wider foam band.
   */
  foamThickness: number;
  /**
   * Linear RGB foam colour. Usually pure white.
   */
  foamColor: [number, number, number];
  /**
   * Choppy displacement strength. Multiplies the height-gradient-derived
   * horizontal displacement applied per cascade in the pack pass. 0 = no
   * chop (round bumps); 0.5–1.5 = realistic Tessendorf-style sharp crests.
   */
  choppyScale: number;
};

/** Default fluid material. */
export const createDefaultFluidMaterial = (
  overrides: Partial<FluidMaterial> = {},
): FluidMaterial => ({
  name: 'fluid',
  // Roughly matches the blog post's deep-fluid tint after gamma compensation.
  deepColor: [0.012, 0.06, 0.09],
  shallowColor: [0.18, 0.36, 0.34],
  fresnelF0: 0.02,
  reflectionStrength: 1,
  refractionStrength: 18,
  specularExponent: 720,
  specularIntensity: 6,
  reflectionTint: [1, 1, 1],
  sssStrength: 0.5,
  sssColor: [0.05, 0.45, 0.35],
  foamStrength: 0.35,
  foamThickness: 1.5,
  foamColor: [1, 1, 1],
  choppyScale: 0.7,
  ...overrides,
});

