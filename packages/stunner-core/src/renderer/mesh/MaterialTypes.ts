export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

/** Texture-slot identifier used by `PbrMaterial.textureTransforms`. */
export type TextureSlot =
  | 'baseColor'
  | 'orm'
  | 'ao'
  | 'rm'
  | 'roughness'
  | 'metallic'
  | 'anisotropy'
  | 'normal'
  | 'emissive';

/**
 * Per-texture UV transform plus UV-set selector.
 *
 * Renderers that don't yet consume per-slot transforms fall back to the
 * material's legacy `uvScaleOffset`. `uvSet=1` requires `MeshGeometry.uv1` to
 * be populated; otherwise the renderer falls back to UV set 0.
 */
export type TextureTransform = {
  scale: Vec2;
  offset: Vec2;
  rotationRad: number;
  uvSet: 0 | 1;
};

/** Sampler configuration applied per texture slot. */
export type TextureSampler = {
  wrapS: 'repeat' | 'clamp' | 'mirror';
  wrapT: 'repeat' | 'clamp' | 'mirror';
  minFilter: 'nearest' | 'linear' | 'linearMipmapLinear';
  magFilter: 'nearest' | 'linear';
  anisotropy: 1 | 2 | 4 | 8 | 16;
};

/** Vertex-color contribution mode (B2). */
export type VertexColorMode = 'ignore' | 'multiply' | 'replace';

/** PBR material definition. */
export type PbrMaterial = {
  /** Display name, used for debugging. */
  name: string;

  // ── Base color ──────────────────────────────────────────────────────────────
  /** Linear-space RGBA base color (albedo). Alpha drives transparency. */
  baseColor: Vec4;

  // ── PBR scalars ─────────────────────────────────────────────────────────────
  /** 0 = dielectric, 1 = metal. */
  metallic: number;
  /** 0 = perfectly smooth, 1 = fully rough. */
  roughness: number;
  /** Additional clear-coat layer strength (KHR_materials_clearcoat style). */
  clearCoatFactor: number;
  /** Clear-coat lobe roughness. */
  clearCoatRoughness: number;
  /** Anisotropy strength (KHR_materials_anisotropy style). */
  anisotropyStrength: number;
  /** Anisotropy rotation in radians. */
  anisotropyRotation: number;

  // ── Emissive ─────────────────────────────────────────────────────────────────
  /**
   * Linear-space RGB emissive color. Values > 1 are intentional (HDR).
   * High emissive contributes to bloom.
   */
  emissive: Vec3;
  /** Multiplier applied on top of the emissive color. */
  emissiveIntensity: number;

  // ── Geometry flags ───────────────────────────────────────────────────────────
  /** Render back-faces in addition to front-faces. */
  twoSided: boolean;
  /**
   * When true the surface ignores the depth buffer (depth test `always`, no
   * depth writes) so it always renders on top of previously-drawn scene
   * geometry. Intended for in-world HUDs / overlays. Only honored on
   * transparent, non-instanced scene meshes today.
   */
  alwaysOnTop?: boolean;
  /**
   * When true the fragment is blended using premultiplied-alpha.
   * baseColor.a drives opacity; 1 = fully opaque.
   */
  transparent: boolean;
  /**
   * How the fragment is blended into the framebuffer when `transparent` is true.
   * Ignored when `transparent` is false.
   *
   * - `'alpha'`     (default) premultiplied-alpha over: src*1 + dst*(1-srcAlpha)
   * - `'additive'`  src*1 + dst*1 — brightens the background, good for emissive sky/glows
   * - `'multiply'`  src*dst + dst*0 — darkens/tints the background
   */
  blendMode?: 'alpha' | 'additive' | 'multiply';
  /**
   * Strength of screen-space refraction applied to transparent surfaces.
   * 0 disables refraction, 1 is full effect.
   */
  refractionStrength: number;
  /**
   * Index of refraction used for transparent reflection/transmission energy split.
   * Typical glass values are around 1.45 - 1.6.
   */
  ior: number;
  /**
   * Number of depth steps used by screen-space refraction thickness search.
   */
  refractionSteps: number;
  /**
   * Base depth bias for accepting background hits during refraction march.
   */
  refractionDepthBias: number;

  /** Controls whether this mesh contributes to shadow casting. */
  castsShadows: boolean;
  /** Controls whether this mesh receives shadow darkening. */
  receivesShadows: boolean;

  // ── Texture slots ────────────────────────────────────────────────────────────
  /**
   * UV transform for texture sampling (legacy single-slot form).
   *
   * Layout: [scaleU, scaleV, offsetU, offsetV].
   * Default [1, 1, 0, 0] samples the full texture range.
   *
   * Use `textureTransforms` for per-slot scale/offset/rotation and per-slot
   * UV-set selection.
   */
  uvScaleOffset: Vec4;

  /**
   * Optional per-slot UV transform + UV-set selection. Slots not listed here
   * fall back to `uvScaleOffset` and UV set 0.
   */
  textureTransforms?: Partial<Record<TextureSlot, TextureTransform>>;

  /**
   * Optional per-slot sampler configuration. Slots not listed here use the
   * renderer's default sampler.
   */
  textureSamplers?: Partial<Record<TextureSlot, TextureSampler>>;

  /**
   * How per-vertex colors (`MeshGeometry.color`) interact with `baseColor`.
   * Defaults to `'ignore'` to preserve current behavior.
   */
  vertexColorMode?: VertexColorMode;

  /**
   * Path or URL for each texture slot. Absent slots use defaults.
   * All textures are expected sRGB unless noted below.
   */
  textures: {
    /** sRGB albedo/opacity texture. Multiplied with baseColor. */
    baseColor?: string;
    /**
     * Linear ORM texture:
     *   R = occlusion, G = roughness, B = metallic.
     */
    orm?: string;
    /** Linear occlusion texture (R). Multiplies ORM occlusion when present. */
    ao?: string;
    /** Linear roughness/metallic texture: R = roughness, G = metallic. */
    rm?: string;
    /** Linear roughness texture (R). Multiplies ORM/RM roughness when present. */
    roughness?: string;
    /** Linear metallic texture (R). Multiplies ORM/RM metallic when present. */
    metallic?: string;
    /** Linear anisotropy texture (RG direction, B strength). */
    anisotropy?: string;
    /** Tangent-space normal map (linear). */
    normal?: string;
    /** sRGB emissive texture. Multiplied with emissive * emissiveIntensity. */
    emissive?: string;
  };

  /**
   * Optional texture IDs resolved through a scene-level texture library.
   *
   * These decouple material definitions from concrete texture URLs.
   */
  textureIds?: {
    baseColor?: string;
    orm?: string;
    ao?: string;
    rm?: string;
    roughness?: string;
    metallic?: string;
    anisotropy?: string;
    normal?: string;
    emissive?: string;
  };

  /**
   * Optional texture-array IDs resolved through scene-level texture-array library.
   */
  textureArrayIds?: {
    baseColor?: string;
  };

  /**
   * Optional per-slot texture array layer selection.
   */
  textureArrayLayers?: {
    baseColor?: number;
  };
};

export const createDefaultMaterial = (overrides: Partial<PbrMaterial> = {}): PbrMaterial => {
  return {
    name: 'default',
    baseColor: [0.8, 0.8, 0.8, 1],
    metallic: 0,
    roughness: 0.5,
    clearCoatFactor: 0,
    clearCoatRoughness: 0,
    anisotropyStrength: 0,
    anisotropyRotation: 0,
    emissive: [0, 0, 0],
    emissiveIntensity: 1,
    twoSided: false,
    transparent: false,
    refractionStrength: 1,
    ior: 1.5,
    refractionSteps: 6,
    refractionDepthBias: 0.0015,
    castsShadows: true,
    receivesShadows: true,
    uvScaleOffset: [1, 1, 0, 0],
    textures: {},
    ...overrides,
  };
};
