export type VertexAttribute = {
  /** Byte offset of this attribute within one vertex record. */
  offset: number;
  /** Number of f32 components: 2 | 3 | 4. */
  components: 2 | 3 | 4;
};

/**
 * Interleaved vertex layout — every vertex stores:
 *   position  (vec3 @ offset 0)
 *   normal    (vec3 @ offset 12)
 *   uv        (vec2 @ offset 24)
 *   tangent   (vec4 @ offset 32)  w = handedness (+1/-1)
 *
 * Stride = 48 bytes.
 */
export const VERTEX_STRIDE_BYTES = 48;
export const VERTEX_ATTRIBUTES: Record<string, VertexAttribute> = {
  position: { offset: 0, components: 3 },
  normal: { offset: 12, components: 3 },
  uv: { offset: 24, components: 2 },
  tangent: { offset: 32, components: 4 },
};

export type MeshGeometry = {
  /** Interleaved f32 vertex data. */
  vertices: Float32Array;
  /** Triangle indices (Uint32). */
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
  /**
   * Optional secondary UV channel (vec2 per vertex, contiguous).
   *
   * Renderers that don't yet consume a second UV channel ignore this field;
   * loaders may populate it for materials that opt in via
   * `PbrMaterial.textureTransforms[slot].uvSet = 1`.
   */
  uv1?: Float32Array;
  /**
   * Optional per-vertex linear-space RGBA color (vec4 per vertex, contiguous).
   *
   * Consumed by materials whose `vertexColorMode` is `'multiply'` or
   * `'replace'`; ignored otherwise.
   */
  color?: Float32Array;
  /**
   * Optional per-vertex skinning streams for rigged meshes.
   *
   * When present:
   * - `jointIndices` is one u16x4 record per vertex.
   * - `jointWeights` is one f32x4 record per vertex.
   *
   * For meshes that need more than four influences per vertex, `skinning8`
   * supplies the extra four influences (joints / weights packed identically).
   * Renderers that haven't enabled the 8-joint code path ignore `skinning8`.
   */
  skinning?: {
    jointIndices: Uint16Array;
    jointWeights: Float32Array;
  };
  /** Optional second set of skinning influences (4 extra joints/vertex). */
  skinning8?: {
    jointIndices: Uint16Array;
    jointWeights: Float32Array;
  };
  /**
   * Optional blend-shape (morph target) deltas. Each target carries deltas
   * relative to the rest pose; the renderer sums weighted deltas before the
   * geometry stage. Sparse targets only deltaize the listed vertex indices.
   */
  morphTargets?: ReadonlyArray<{
    name: string;
    /** Position deltas, length = (sparseIndices?.length ?? vertexCount) * 3. */
    positions: Float32Array;
    /** Optional normal deltas (length matches positions/3 * 3). */
    normals?: Float32Array;
    /** Optional tangent deltas (vec3, length matches positions). */
    tangents?: Float32Array;
    /** When set, deltas only apply to these vertex indices. */
    sparseIndices?: Uint32Array;
  }>;
  /**
   * Optional mutable geometry version used by dynamic upload paths.
   * Increment this when `vertices` are updated in-place.
   */
  version?: number;
};
