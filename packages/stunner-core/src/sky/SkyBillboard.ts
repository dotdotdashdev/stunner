import type { MeshGeometry } from '../renderer/mesh/MeshTypes';
import { VERTEX_STRIDE_BYTES } from '../renderer/mesh/MeshTypes';
import type { PbrMaterial } from '../renderer/mesh/MaterialTypes';
import type { SceneMeshInstance, Mat4 } from '../renderer/mesh/SceneTypes';
import { mat4Identity } from '../renderer/mesh/SceneTypes';

const F32_PER_VERTEX = VERTEX_STRIDE_BYTES / 4;

export type SkyBillboardBlendMode = 'alpha' | 'additive' | 'multiply';

export type SkyBillboardOptions = {
  /**
   * Material applied to the quad. The billboard mutates this material's
   * `transparent`, `blendMode`, and `twoSided` flags so it composites the way
   * a sky element should; everything else (textures, emissive, intensity,
   * etc.) is left untouched. Build with `createDefaultMaterial` and assign a
   * texture id under `material.textureIds.emissive` (and/or `baseColor`).
   */
  material: PbrMaterial;
  /**
   * Compositing mode against the framebuffer. `'additive'` is the typical
   * choice for moons/suns that should "add light" over the sky.
   */
  blendMode: SkyBillboardBlendMode;
  /**
   * Compass-style azimuth in degrees, measured around +Y from -Z (north).
   * `0` places the billboard along -Z; `90` puts it along +X (east); `180`
   * along +Z (south); `-90` / `270` along -X (west).
   */
  azimuthDegrees: number;
  /**
   * Elevation angle above the XZ horizon plane, in degrees. `0` is on the
   * horizon, `90` is straight up.
   */
  elevationDegrees: number;
  /**
   * Distance from the world origin `[0, 0, 0]` along the (azimuth, elevation)
   * direction. Use just inside your sky radius so the billboard sits in front
   * of the sky sphere.
   */
  distance: number;
  /** Quad width in world units. */
  width: number;
  /** Quad height in world units. */
  height: number;
};

const buildQuadGeometry = (): MeshGeometry => {
  // Unit quad in the local XY plane, centred on the origin, normal +Z. The
  // per-frame world transform scales it by (width, height, 1) and rotates it
  // so its +Z normal points at the camera.
  const vertexCount = 4;
  const indexCount = 6;
  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);
  const writeVertex = (
    i: number,
    px: number, py: number,
    u: number, v: number,
  ): void => {
    const base = i * F32_PER_VERTEX;
    vertices[base + 0] = px; vertices[base + 1] = py; vertices[base + 2] = 0;
    // Normals point along +Z; the material is two-sided so the back is also
    // lit if the rotation ever inverts.
    vertices[base + 3] = 0; vertices[base + 4] = 0; vertices[base + 5] = 1;
    vertices[base + 6] = u; vertices[base + 7] = v;
    vertices[base + 8] = 1; vertices[base + 9] = 0;
    vertices[base + 10] = 0; vertices[base + 11] = 1;
  };
  // v=0 at the top so the texture renders right-side-up when the quad faces
  // the camera with world +Y as the local up axis.
  writeVertex(0, -0.5, -0.5, 0, 1);
  writeVertex(1,  0.5, -0.5, 1, 1);
  writeVertex(2, -0.5,  0.5, 0, 0);
  writeVertex(3,  0.5,  0.5, 1, 0);
  indices[0] = 0; indices[1] = 1; indices[2] = 2;
  indices[3] = 2; indices[4] = 1; indices[5] = 3;
  return { vertices, indices, vertexCount, indexCount };
};

const sharedQuadGeometry: MeshGeometry = buildQuadGeometry();

const azElToWorld = (
  azimuthDegrees: number,
  elevationDegrees: number,
  distance: number,
): [number, number, number] => {
  const az = (azimuthDegrees * Math.PI) / 180;
  const el = (elevationDegrees * Math.PI) / 180;
  const cosEl = Math.cos(el);
  // Convention: az=0 → -Z, az=+90 → +X, el=+90 → +Y.
  const x = distance * cosEl * Math.sin(az);
  const y = distance * Math.sin(el);
  const z = -distance * cosEl * Math.cos(az);
  return [x, y, z];
};

/**
 * A flat textured quad anchored to a fixed world-space position derived from
 * (azimuth, elevation, distance) — much like the engine's key light direction
 * but pinned at a finite distance — that rotates each frame to face the
 * camera. Intended for sun / moon / cloud-card style sky elements rendered
 * just inside the sky sphere.
 *
 * Call `update(cameraLocation)` once per frame (e.g. from `frameHooks.beforeFrame`)
 * to recompute the orientation. The mesh's `transform` matrix is mutated in
 * place so callers do not need to resubmit the scene.
 */
export class SkyBillboard {
  /** Scene mesh entry to drop into `RenderScene.meshes`. */
  readonly mesh: SceneMeshInstance;
  /**
   * World-space anchor position of the quad's centre. Mutated in place by
   * `setPlacement`; do not reassign.
   */
  readonly worldPosition: [number, number, number];
  /** Quad width in world units. Update via `setPlacement`. */
  width: number;
  /** Quad height in world units. Update via `setPlacement`. */
  height: number;
  azimuthDegrees: number;
  elevationDegrees: number;
  distance: number;

  constructor(options: SkyBillboardOptions) {
    this.width = options.width;
    this.height = options.height;
    this.azimuthDegrees = options.azimuthDegrees;
    this.elevationDegrees = options.elevationDegrees;
    this.distance = options.distance;
    this.worldPosition = azElToWorld(
      options.azimuthDegrees,
      options.elevationDegrees,
      options.distance,
    );

    const material = options.material;
    // Force the compositing flags the billboard relies on; leave textures,
    // emissive colour/intensity, and other PBR knobs to the caller.
    material.blendMode = options.blendMode;
    material.transparent = true;
    material.twoSided = true;

    const transform: Mat4 = mat4Identity();
    // Initial transform with no camera info: position the quad at its anchor
    // facing -Z (toward a camera on +Z). `update` will overwrite this on the
    // first frame.
    transform[0] = this.width;
    transform[5] = this.height;
    transform[12] = this.worldPosition[0];
    transform[13] = this.worldPosition[1];
    transform[14] = this.worldPosition[2];

    this.mesh = {
      geometry: sharedQuadGeometry,
      material,
      transform,
    };
  }

  /**
   * Rebuild the world transform so the quad faces the camera. Call once per
   * frame from `frameHooks.beforeFrame` with `hookContext.cameraLocation`.
   */
  update(cameraLocation: readonly [number, number, number]): void {
    const transform = this.mesh.transform;
    if (!transform) return;
    const px = this.worldPosition[0];
    const py = this.worldPosition[1];
    const pz = this.worldPosition[2];
    let fx = cameraLocation[0] - px;
    let fy = cameraLocation[1] - py;
    let fz = cameraLocation[2] - pz;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    fx /= fLen; fy /= fLen; fz /= fLen;
    // right = normalize(cross(worldUp, forward))
    let rx = fz;
    let ry = 0;
    let rz = -fx;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen < 1e-5) {
      // Camera nearly directly above/below: fall back to world +X as right.
      rx = 1; ry = 0; rz = 0;
    } else {
      rx /= rLen; ry /= rLen; rz /= rLen;
    }
    // up = cross(forward, right)
    const ux = fy * rz - fz * ry;
    const uy = fz * rx - fx * rz;
    const uz = fx * ry - fy * rx;

    const w = this.width;
    const h = this.height;
    // Column-major: col0 = right*w, col1 = up*h, col2 = forward, col3 = pos.
    transform[0]  = rx * w; transform[1]  = ry * w; transform[2]  = rz * w; transform[3]  = 0;
    transform[4]  = ux * h; transform[5]  = uy * h; transform[6]  = uz * h; transform[7]  = 0;
    transform[8]  = fx;     transform[9]  = fy;     transform[10] = fz;     transform[11] = 0;
    transform[12] = px;     transform[13] = py;     transform[14] = pz;     transform[15] = 1;
  }

  /**
   * Update the quad's anchor (azimuth/elevation/distance) and/or size.
   * Any field omitted is left unchanged. The next `update()` call will
   * rebuild the transform from the new values.
   */
  setPlacement(placement: {
    azimuthDegrees?: number;
    elevationDegrees?: number;
    distance?: number;
    width?: number;
    height?: number;
  }): void {
    if (placement.azimuthDegrees !== undefined) this.azimuthDegrees = placement.azimuthDegrees;
    if (placement.elevationDegrees !== undefined) this.elevationDegrees = placement.elevationDegrees;
    if (placement.distance !== undefined) this.distance = placement.distance;
    if (placement.width !== undefined) this.width = placement.width;
    if (placement.height !== undefined) this.height = placement.height;
    const next = azElToWorld(this.azimuthDegrees, this.elevationDegrees, this.distance);
    this.worldPosition[0] = next[0];
    this.worldPosition[1] = next[1];
    this.worldPosition[2] = next[2];
  }
}
