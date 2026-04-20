export type Vec3 = [number, number, number];
export type BaseLight = {
  id: number;
  color: Vec3;
  intensity: number;
  castsShadows: boolean;
  shadowIndex: number;
};
export type PointLight = BaseLight & {
  type: 'point';
  position: Vec3;
  range: number;
};
export type SpotLight = BaseLight & {
  type: 'spot';
  position: Vec3;
  direction: Vec3;
  range: number;
  innerConeCos: number;
  outerConeCos: number;
};
export type DirectionalLight = BaseLight & {
  type: 'directional';
  direction: Vec3;
};
/**
 * Area light shapes. `cylinder` is a USD-style line-emitter approximation; on
 * backends without a dedicated cylinder LTC integral it falls back to a
 * capsule of point lights and a per-shape doc note tracks the limitation.
 */
export type AreaLightShape = 'rect' | 'disc' | 'cylinder';
export type AreaLight = BaseLight & {
  type: 'area';
  position: Vec3;
  direction: Vec3;
  right: Vec3;
  up: Vec3;
  size: [number, number];
  shape: AreaLightShape;
  range: number;
  /**
   * Cylinder length (along `direction`). Required for `shape='cylinder'`,
   * ignored otherwise.
   */
  length?: number;
};
/**
 * Image-based dome light. Contributes to the scene's IBL slot; renderers may
 * fall back to a constant `color * intensity` when no environment texture is
 * registered on the scene.
 */
export type DomeLight = BaseLight & {
  type: 'dome';
  /** Optional URI/id for an equirectangular HDR environment. */
  environmentTextureId?: string;
  /** World-space rotation around Y, in radians. */
  rotationY?: number;
};
export type RenderLight = PointLight | SpotLight | DirectionalLight | AreaLight | DomeLight;
