import type { MeshGeometry } from '../renderer/mesh/MeshTypes';
import { VERTEX_STRIDE_BYTES } from '../renderer/mesh/MeshTypes';
import type { PbrMaterial } from '../renderer/mesh/MaterialTypes';
import { createDefaultMaterial } from '../renderer/mesh/MaterialTypes';
import type { SceneMeshInstance } from '../renderer/mesh/SceneTypes';

const F32_PER_VERTEX = VERTEX_STRIDE_BYTES / 4;

export type SkyTint = [number, number, number];

export type SkySphereOptions = {
  /**
   * Texture id registered in the scene's `textureLibrary`. The image must be
   * an equirectangular (latitude/longitude) panorama where u maps to longitude
   * (0 → -Z, sweeping CCW) and v maps to latitude (0 = top / +Y, 1 = bottom / -Y).
   */
  textureId: string;
  /**
   * Sphere radius. Should comfortably enclose your camera's far clip distance.
   * Defaults to 800 (well within the 1000-unit Camera default far plane).
   */
  radius?: number;
  /**
   * Sphere mesh resolution. Defaults to 64×32, which is a good balance between
   * tessellation quality near the poles and vertex count.
   */
  widthSegments?: number;
  heightSegments?: number;
  /**
   * HDR-friendly emissive multiplier. Defaults to 1.
   */
  intensity?: number;
  /**
   * Per-channel tint multiplier applied to the texture. Defaults to white.
   */
  tint?: SkyTint;
  /**
   * 0..1 alpha-blend amount between this textured sky and the renderer's
   * procedural sky behind it (key light, horizon, fog). See `SkyBoxOptions`
   * for full semantics. Defaults to 1 (fully replace).
   */
  blendAmount?: number;
  /**
   * How the sky composites with the procedural sky / cleared color behind it.
   * Only applied when `blendAmount < 1` (i.e. the sky is rendered transparent).
   * Defaults to `'alpha'` (premultiplied-alpha over).
   */
  blendMode?: 'alpha' | 'additive' | 'multiply';
  /**
   * When true, use the sky texture's alpha channel for per-pixel transparency.
   * Defaults to false so PNG alpha does not dim emissive sky color unless
   * explicitly requested (e.g. cutout/soft-edge skies).
   */
  useTextureAlpha?: boolean;
  /**
   * Optional material name. Defaults to `'sky-sphere'`.
   */
  materialName?: string;
};

const buildSkySphereGeometry = (
  radius: number,
  widthSegments: number,
  heightSegments: number,
): MeshGeometry => {
  const ws = Math.max(8, widthSegments);
  const hs = Math.max(4, heightSegments);
  const vertexCount = (ws + 1) * (hs + 1);
  const indexCount = ws * hs * 6;
  const vertices = new Float32Array(vertexCount * F32_PER_VERTEX);
  const indices = new Uint32Array(indexCount);

  let vi = 0;
  for (let stack = 0; stack <= hs; stack += 1) {
    const phi = (stack / hs) * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const v = stack / hs;
    for (let slice = 0; slice <= ws; slice += 1) {
      // Offset theta by π so u = 0 sits behind the viewer (-Z), matching the
      // typical equirectangular panorama orientation.
      const theta = (slice / ws) * Math.PI * 2 + Math.PI;
      const sinTheta = Math.sin(theta);
      const cosTheta = Math.cos(theta);
      const nx = sinPhi * cosTheta;
      const ny = cosPhi;
      const nz = sinPhi * sinTheta;
      const u = slice / ws;
      const base = vi * F32_PER_VERTEX;
      vertices[base + 0] = nx * radius;
      vertices[base + 1] = ny * radius;
      vertices[base + 2] = nz * radius;
      // Normals point outward; the sky material is twoSided so the inside is
      // visible to the camera at the centre.
      vertices[base + 3] = nx;
      vertices[base + 4] = ny;
      vertices[base + 5] = nz;
      vertices[base + 6] = u;
      vertices[base + 7] = v;
      // Neutral tangent — emissive sky material does not consume it.
      vertices[base + 8] = -sinTheta;
      vertices[base + 9] = 0;
      vertices[base + 10] = cosTheta;
      vertices[base + 11] = 1;
      vi += 1;
    }
  }

  let ii = 0;
  for (let stack = 0; stack < hs; stack += 1) {
    for (let slice = 0; slice < ws; slice += 1) {
      const a = stack * (ws + 1) + slice;
      const b = a + (ws + 1);
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = a + 1;
      indices[ii++] = b;
      indices[ii++] = b + 1;
      indices[ii++] = a + 1;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
};

const buildSkyMaterial = (
  name: string,
  textureId: string,
  intensity: number,
  tint: SkyTint,
  blendAmount: number,
  blendMode: 'alpha' | 'additive' | 'multiply',
  useTextureAlpha: boolean,
): PbrMaterial => {
  const alpha = Math.max(0, Math.min(1, blendAmount));
  const material = createDefaultMaterial({ name });
  material.baseColor = [0, 0, 0, alpha];
  material.metallic = 0;
  material.roughness = 1;
  material.clearCoatFactor = 0;
  material.clearCoatRoughness = 1;
  // Sky should never behave like refractive glass in composite/reflection.
  material.refractionStrength = 0;
  material.twoSided = true;
  // Keep non-alpha blend modes in the transparent path; for alpha mode, only
  // force transparent when blendAmount or texture alpha requires it.
  material.transparent = alpha < 0.999 || blendMode !== 'alpha' || useTextureAlpha;
  material.blendMode = blendMode;
  material.castsShadows = false;
  material.receivesShadows = false;
  material.emissive = [tint[0] * alpha, tint[1] * alpha, tint[2] * alpha];
  material.emissiveIntensity = intensity;
  // Emissive drives color; baseColor is only bound when texture alpha should
  // influence transparency.
  material.textureIds = {
    ...(material.textureIds ?? {}),
    ...(useTextureAlpha ? { baseColor: textureId } : {}),
    emissive: textureId,
  };
  return material;
};

/**
 * Build a giant inverted UV-sphere that displays an equirectangular panorama
 * as a sky.
 *
 * The returned mesh is opaque and emissive-only (it ignores scene lighting and
 * does not cast shadows). Drop it into `RenderScene.meshes` and ensure the
 * referenced `textureId` is registered in `RenderScene.textureLibrary`.
 */
export const createSkySphere = (options: SkySphereOptions): SceneMeshInstance => {
  const radius = Math.max(1, options.radius ?? 800);
  const intensity = Math.max(0, options.intensity ?? 1);
  const tint: SkyTint = options.tint ?? [1, 1, 1];
  const widthSegments = options.widthSegments ?? 64;
  const heightSegments = options.heightSegments ?? 32;
  const blendAmount = options.blendAmount ?? 1;
  const blendMode = options.blendMode ?? 'alpha';
  const useTextureAlpha = options.useTextureAlpha ?? false;
  const geometry = buildSkySphereGeometry(radius, widthSegments, heightSegments);
  const material = buildSkyMaterial(
    options.materialName ?? 'sky-sphere',
    options.textureId,
    intensity,
    tint,
    blendAmount,
    blendMode,
    useTextureAlpha,
  );
  return { geometry, material };
};
