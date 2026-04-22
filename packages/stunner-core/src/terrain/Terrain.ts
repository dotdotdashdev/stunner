import type { MeshGeometry } from '../renderer/mesh/MeshTypes';
import type { PbrMaterial } from '../renderer/mesh/MaterialTypes';
import { createDefaultMaterial } from '../renderer/mesh/MaterialTypes';
import type { SceneMeshInstance } from '../renderer/mesh/SceneTypes';
import { createPlane } from '../renderer/mesh/MeshFactory';
import {
  applyImageDisplacement,
  loadDisplacementImage,
  type DisplacementChannel,
} from '../renderer/mesh/MeshDisplacement';

export type TerrainOptions = {
  /** World-space size in X. Defaults to `100`. */
  width?: number;
  /** World-space size in Z. Defaults to `100`. */
  depth?: number;
  /**
   * Plane subdivision along X / Z. More segments = smoother displacement at
   * the cost of more vertices. Defaults to `256` × `256`.
   */
  widthSegments?: number;
  depthSegments?: number;
  /** URL of the heightmap image used for vertex displacement. */
  heightmapUrl: string;
  /**
   * Source channel sampled from the heightmap (after sRGB → linear).
   * Defaults to `'luminance'` so colour and grayscale heightmaps both work.
   */
  heightmapChannel?: DisplacementChannel;
  /** World-space displacement multiplier in metres. Defaults to `5`. */
  heightScale?: number;
  /**
   * Constant world-space offset added to the sampled height. Defaults to
   * `-heightScale * 0.5` so the average pixel sits at y=0.
   */
  heightBias?: number;
  /** Optional pre-built material. If omitted, a matte default is created. */
  material?: PbrMaterial;
  /** Optional material name when the default material is generated. */
  materialName?: string;
};

export type TerrainResult = {
  /** Push this into `RenderScene.meshes`. */
  mesh: SceneMeshInstance;
  /** Resolved geometry (already mutated with displacement + recomputed normals). */
  geometry: MeshGeometry;
  /** World-space size in X. */
  width: number;
  /** World-space size in Z. */
  depth: number;
  /** Subdivision along X. */
  widthSegments: number;
  /** Subdivision along Z. */
  depthSegments: number;
  /**
   * Bilinearly sample the displaced terrain height at a world-space (x, z).
   *
   * Coordinates outside the terrain footprint are clamped to the edge.
   * Returns the world-space Y of the surface (already includes any
   * `heightBias` applied during construction).
   */
  sampleHeight: (x: number, z: number) => number;
};

/**
 * Build a subdivided plane and bake a heightmap into per-vertex displacement.
 *
 * The mesh is centred at the origin in the XZ plane, faces +Y, and uses the
 * engine's standard interleaved vertex layout. After displacement, normals
 * and tangents are recomputed by `applyImageDisplacement` so lighting and
 * normal-mapping pick up the new surface.
 *
 * The returned promise resolves once the heightmap image has been decoded
 * and applied. The terrain is fully ready for `engine.setScene(...)` at that
 * point — there is no per-frame work.
 */
export const createTerrain = async (
  options: TerrainOptions,
): Promise<TerrainResult> => {
  const width = options.width ?? 100;
  const depth = options.depth ?? 100;
  const widthSegments = Math.max(1, options.widthSegments ?? 256);
  const depthSegments = Math.max(1, options.depthSegments ?? 256);
  const heightScale = options.heightScale ?? 5;
  const heightBias = options.heightBias ?? -heightScale * 0.5;
  const channel = options.heightmapChannel ?? 'luminance';

  const geometry = createPlane({ width, depth, widthSegments, depthSegments });
  const image = await loadDisplacementImage(options.heightmapUrl);
  applyImageDisplacement(geometry, image, {
    scale: heightScale,
    bias: heightBias,
    channel,
    // Heightmap is sampled across the plane's full UV (0..1); tiling lives
    // on the surface material independently of the displacement.
    uvScale: [1, 1],
    uvOffset: [0, 0],
  });

  const material = options.material ?? buildDefaultTerrainMaterial(options.materialName);
  const mesh: SceneMeshInstance = { geometry, material };
  const sampleHeight = createHeightSampler(geometry, width, depth, widthSegments, depthSegments);
  return { mesh, geometry, width, depth, widthSegments, depthSegments, sampleHeight };
};

const F32_PER_VERTEX = 12;

// Bilinearly interpolate the post-displacement Y at any world-space (x, z).
// The plane is centred at origin and lies in XZ, so a normalised
// (u, v) in [0, 1] maps directly to a vertex grid index range.
const createHeightSampler = (
  geometry: MeshGeometry,
  width: number,
  depth: number,
  widthSegments: number,
  depthSegments: number,
): ((x: number, z: number) => number) => {
  const verts = geometry.vertices;
  const cols = widthSegments + 1;
  const rows = depthSegments + 1;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;

  const yAt = (i: number, j: number): number => {
    const ci = i < 0 ? 0 : i > widthSegments ? widthSegments : i;
    const cj = j < 0 ? 0 : j > depthSegments ? depthSegments : j;
    return verts[(cj * cols + ci) * F32_PER_VERTEX + 1] ?? 0;
  };

  return (x: number, z: number): number => {
    const u = ((x + halfW) / width) * widthSegments;
    const v = ((z + halfD) / depth) * depthSegments;
    const i0 = Math.floor(u);
    const j0 = Math.floor(v);
    const tx = u - i0;
    const tz = v - j0;
    const y00 = yAt(i0, j0);
    const y10 = yAt(i0 + 1, j0);
    const y01 = yAt(i0, j0 + 1);
    const y11 = yAt(i0 + 1, j0 + 1);
    const y0 = y00 + (y10 - y00) * tx;
    const y1 = y01 + (y11 - y01) * tx;
    return y0 + (y1 - y0) * tz;
  };
};

const buildDefaultTerrainMaterial = (name?: string): PbrMaterial => {
  const material = createDefaultMaterial({ name: name ?? 'terrain' });
  material.baseColor = [1, 1, 1, 1];
  material.metallic = 0;
  material.roughness = 1;
  material.clearCoatFactor = 0;
  material.clearCoatRoughness = 1;
  material.transparent = false;
  material.twoSided = false;
  return material;
};
