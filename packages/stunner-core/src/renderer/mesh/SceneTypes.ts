import type { PbrMaterial } from './MaterialTypes';
import type { MeshGeometry } from './MeshTypes';
import type { RenderLight } from '../lights/LightTypes';
import type { Camera } from '../../camera/Camera';

export type Mat4 = Float32Array;

/**
 * Optional hierarchical scene-graph node. Renderers that consume `RenderScene`
 * via the legacy flat `meshes`/`lights` arrays can ignore the `nodes` field
 * entirely; loaders that emit hierarchical structure (e.g. USD/glTF) populate
 * both representations and the renderer flattens `nodes` at submit time.
 */
export type SceneNode = {
  name?: string;
  /**
   * Local column-major 4x4 transform relative to the parent. Identity when
   * omitted.
   */
  transform?: Mat4;
  children?: SceneNode[];
  mesh?: SceneMeshInstance;
  light?: RenderLight;
};

/**
 * Optional environment lighting source attached to a `RenderScene`. Populated
 * by USD `DomeLight` and similar IBL inputs.
 */
export type SceneEnvironment = {
  textureId?: string;
  intensity?: number;
  rotationY?: number;
  tint?: [number, number, number];
};

export type SceneMeshInstance = {
  geometry: MeshGeometry;
  material: PbrMaterial;
  /**
   * Column-major 4×4 world transform matrix.
   * When absent, identity is assumed.
   */
  transform?: Mat4;
  /**
   * Optional discrete level-of-detail chain. Entries must be sorted by
   * ascending `distance`; the renderer picks the highest-indexed entry
   * whose `distance` is still less than the camera-to-instance distance.
   *
   * When omitted, the primary `geometry` is always used. Switch distances
   * are world units. The selection helper lives in
   * `renderer/mesh/LodSelection.ts`.
   */
  lod?: LodChainEntry[];
  /**
   * Optional distance at which the instance begins fading toward fully
   * transparent. Below `fadeStart` the instance renders at full opacity;
   * between `fadeStart` and `fadeEnd` opacity decays linearly; beyond
   * `fadeEnd` the instance is culled. Both values are world units.
   */
  fadeStart?: number;
  fadeEnd?: number;
};

/**
 * Discrete LOD-chain entry. `distance` is the world-unit camera distance
 * at which `geometry` becomes the active LOD. Pair with progressively
 * lower-detail geometries to swap in cheaper meshes as the camera pulls
 * back; the cheapest entry should sit at the largest distance.
 */
export type LodChainEntry = {
  distance: number;
  geometry: MeshGeometry;
};

export type SceneInstancedMesh = {
  geometry: MeshGeometry;
  /**
   * Fallback material used when no indexed material table is provided.
   */
  material: PbrMaterial;
  /**
   * Optional material table for indexed per-instance material selection.
   */
  instanceMaterials?: PbrMaterial[];
  /**
   * Column-major 4x4 world transforms, one per instance.
   */
  instanceTransforms: Mat4[];
  /**
   * Optional per-instance material index into `instanceMaterials`.
   *
   * When omitted, index 0 is assumed for all instances.
   */
  instanceMaterialIndices?: number[];
  /**
   * Optional per-instance custom attributes.
   *
   * Each array must either be omitted or match `instanceTransforms.length`.
   * The renderer maps these to dedicated instanced vertex attributes so shader
   * code can consume generic extra instance data.
   */
  instanceCustomData?: {
    custom0?: [number, number, number, number][];
    custom1?: [number, number, number, number][];
  };
  /**
   * Optional external GPU-driven instancing source.
   *
   * When omitted, the renderer uses the default CPU-packed instance upload path.
   * When provided with mode `gpuExternal`, the renderer binds user-provided
   * vertex buffers for per-instance attributes and uses `instanceCount`.
   */
  drawSource?: SceneInstancedDrawSource;
  /**
   * Optional monotonically-increasing version stamp.
   *
   * When provided, the renderer uses it to skip re-uploading instance
   * transform / attribute buffers on frames where the value has not changed
   * since the previous frame for this mesh. Bump it whenever the contents of
   * `instanceTransforms`, `instanceMaterialIndices`, or `instanceCustomData`
   * are mutated, or when `instanceTransforms.length` changes.
   *
   * Omit it (the default) for the always-upload behavior, which is the safe
   * fallback for callers that mutate instance data in place every frame.
   */
  version?: number;
  /**
   * Optional discrete LOD chain shared by every instance in this batch.
   * See `SceneMeshInstance.lod` for selection semantics; for instanced
   * meshes the renderer evaluates LOD against the batch centroid (or
   * `worldBounds.center` when provided) rather than per-instance, so a
   * single LOD index is selected for the whole draw.
   *
   * Per-instance LOD chain selection is reserved for a future revision;
   * authoring this field today affects only the batch-wide pick.
   */
  lod?: LodChainEntry[];
  /**
   * Optional batch-wide distance fade. See `SceneMeshInstance.fadeStart`
   * for semantics. Per-instance fade alpha through the instance buffer is
   * reserved for a future revision; today the entire batch is culled when
   * the centroid distance exceeds `fadeEnd`.
   */
  fadeStart?: number;
  fadeEnd?: number;
};

export type SceneExternalInstanceBufferBinding = {
  buffer: GPUBuffer;
  layout: GPUVertexBufferLayout;
  /**
   * Optional byte offset to use when binding this buffer.
   */
  offset?: number;
};

export type SceneInstancedRigResources = {
  /**
   * Storage buffer with contiguous mat4 palette data.
   *
   * Layout: one matrix per rig joint, packed as 16 float32 values.
   */
  paletteBuffer: GPUBuffer;
  /**
   * Maximum number of matrices available in `paletteBuffer`.
   * Used for bounds validation and safe clamping in shader paths.
   */
  maxPaletteMatrices: number;
};

export type SceneInstancedDrawSource =
  | {
      mode: 'cpuPacked';
    }
  | {
      mode: 'gpuExternal';
      instanceCount: number;
      instanceBuffers: SceneExternalInstanceBufferBinding[];
      /**
       * Optional profile for instance streams.
       *
       * - `standard`: default instanced material path.
       * - `rigged`: enables optional per-instance rig metadata and GPU palette skinning.
       */
      profile?: 'standard' | 'rigged';
      /**
       * Required when `profile` is `rigged`.
       */
      rig?: SceneInstancedRigResources;
      /**
       * Optional world bounds used by frustum culling.
       *
       * When omitted, culling for this instanced mesh is disabled.
       */
      worldBounds?: {
        center: [number, number, number];
        radius: number;
      };
    };

/** Renderer-managed pixel format for a dynamic texture. */
export type DynamicTextureFormat = 'rgba8unorm-srgb' | 'rgba8unorm' | 'rgba16float';

/**
 * Render the scene from an offline camera into a sampleable texture.
 * Materials reference the result by its registry id through `textureIds`.
 */
export type DynamicRenderTargetSource = {
  kind: 'renderTarget';
  /** Output width in pixels (>= 1). */
  width: number;
  /** Output height in pixels (>= 1). */
  height: number;
  /** Offline camera used to render this target. */
  camera: Camera;
  /**
   * Optional alternate scene to render into this target. Defaults to the
   * scene currently submitted to the renderer.
   *
   * NOTE: v1 renders the main submitted scene; honoring a per-target scene
   * is a documented future refinement. Keep the field so the API is forward-
   * compatible.
   */
  scene?: RenderScene;
  /** Linear-space clear color. Defaults to [0, 0, 0, 1]. */
  clearColor?: [number, number, number, number];
  /** When false the target keeps its previous contents. Defaults to true. */
  enabled?: boolean;
  /** Output format. Defaults to 'rgba8unorm-srgb' (display-ready). */
  format?: DynamicTextureFormat;
};

/**
 * Upload a CPU canvas / bitmap into a sampleable texture. Bump `version`
 * whenever the pixels change to trigger a re-upload.
 */
export type DynamicCanvasSource = {
  kind: 'canvas';
  /** The CPU image source to upload. */
  source: HTMLCanvasElement | OffscreenCanvas | ImageBitmap;
  /** Monotonic counter; increment on every content change. */
  version: number;
  /** Output format. Defaults to 'rgba8unorm-srgb'. */
  format?: DynamicTextureFormat;
  /**
   * Store premultiplied alpha so the result matches the renderer's
   * premultiplied transparent blend. Defaults to true.
   */
  premultipliedAlpha?: boolean;
  /** Flip vertically on upload. Defaults to false. */
  flipY?: boolean;
};

export type DynamicTextureSource = DynamicRenderTargetSource | DynamicCanvasSource;

export type RenderScene = {
  meshes: SceneMeshInstance[];
  instancedMeshes?: SceneInstancedMesh[];
  /**
   * Optional shared texture table used by material texture IDs.
   */
  textureLibrary?: Record<string, string>;
  textureArrayLibrary?: Record<string, string[]>;
  /**
   * Optional registry of renderer-managed dynamic textures (render-to-texture
   * and CPU-canvas sources). Reference an entry from a material via
   * `material.textureIds[slot] = '<id>'`, exactly like `textureLibrary` ids.
   */
  dynamicTextures?: Record<string, DynamicTextureSource>;
  /**
   * Optional equirectangular environment map used by reflection lookups when
   * a reflected ray escapes probe / planar reflection coverage.
   * The texture is resolved through `textureLibrary`.
   */
  environmentMap?: {
    /** Texture id registered in `textureLibrary`. Must be an equirectangular panorama. */
    textureId: string;
    /** Multiplier applied to sampled environment color. Defaults to 1. */
    intensity?: number;
  };
  /**
   * Optional local reflection probes consumed by the reflection composite.
   */
  reflectionProbes?: {
    position: [number, number, number];
    radius: number;
    strength?: number;
    tint?: [number, number, number];
  }[];
  /**
   * Optional planar reflection descriptors consumed by the reflection composite.
   * Plane equation is dot(normal, worldPosition) + offset = 0.
   */
  planarReflections?: {
    normal: [number, number, number];
    offset: number;
    fadeStart?: number;
    fadeEnd?: number;
    strength?: number;
  }[];
  /**
   * Enables the renderer's directional/fill light terms for this scene.
   * Defaults to true when omitted.
   */
  directionalLightingEnabled?: boolean;
  /**
   * Per-scene directional light intensity multiplier.
   * Defaults to 1 when omitted.
   */
  directionalLightingIntensity?: number;
  /**
   * Per-scene directional light vector (from surface toward light source).
   * Defaults to the renderer config key light direction when omitted.
   */
  keyLightDirection?: [number, number, number];
  /**
   * Per-scene key light source size multiplier used for sky sun-disk rendering.
   * 1.0 preserves the renderer default appearance.
   */
  keyLightSourceSize?: number;
  /**
   * Optional per-scene override for directional shadow-map depth bias.
   */
  shadowMapBiasOverride?: number;
  /**
   * Optional per-scene override for directional shadow-map filtering softness.
   */
  shadowMapSoftnessOverride?: number;
  lights: RenderLight[];
  /**
   * Optional hierarchical scene-graph representation. Renderers may flatten
   * this into the legacy `meshes`/`lights` arrays at submit time; loaders
   * that don't need hierarchy can leave this undefined.
   */
  nodes?: SceneNode[];
  /**
   * Optional image-based environment lighting source.
   */
  environment?: SceneEnvironment;
};

// ── Matrix helpers ─────────────────────────────────────────────────────────────

export const mat4Identity = (): Mat4 => {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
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
