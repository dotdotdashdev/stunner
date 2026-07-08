// LightConverter — UsdLux types → Stunner `RenderLight`s and an optional
// `SceneEnvironment` for DomeLight.

import type { Stage } from '../Stage';
import type { ComposedPrim } from '../compose/PrimIndex';
import type { RenderLight, SceneEnvironment } from '@dotdotdash/stunner-core';
import { asAssetPath, asBool, asNumber, asVec3, getAttr } from './Values';
import type { Mat4 } from './Xformable';

const DEFAULT_COLOR: [number, number, number] = [1, 1, 1];

const transformPoint = (m: Mat4, p: [number, number, number]): [number, number, number] => {
  return [
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
  ];
};

const transformDir = (m: Mat4, d: [number, number, number]): [number, number, number] => {
  return [
    m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
    m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
    m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
  ];
};

const norm = (v: [number, number, number]): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Approximate Kelvin → linear sRGB (Tanner Helland fit). */
const kelvinToRGB = (k: number): [number, number, number] => {
  const t = k / 100;
  let r: number, g: number, b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const clamp = (n: number) => Math.max(0, Math.min(255, n)) / 255;
  return [clamp(r), clamp(g), clamp(b)];
};

export type LightConvertResult = {
  light?: RenderLight;
  environment?: SceneEnvironment;
};

let nextLightId = 1;

const baseFields = (
  stage: Stage,
  prim: ComposedPrim,
): { color: [number, number, number]; intensity: number; castsShadows: boolean } => {
  const color = asVec3(getAttr(stage, prim, 'inputs:color')) ?? asVec3(getAttr(stage, prim, 'color')) ?? DEFAULT_COLOR;
  let intensity = asNumber(getAttr(stage, prim, 'inputs:intensity')) ?? asNumber(getAttr(stage, prim, 'intensity')) ?? 1;
  const exposure = asNumber(getAttr(stage, prim, 'inputs:exposure')) ?? asNumber(getAttr(stage, prim, 'exposure')) ?? 0;
  intensity *= Math.pow(2, exposure);
  const enableTemp = asBool(getAttr(stage, prim, 'inputs:enableColorTemperature'))
    ?? asBool(getAttr(stage, prim, 'enableColorTemperature'))
    ?? false;
  let outColor: [number, number, number] = [color[0], color[1], color[2]];
  if (enableTemp) {
    const tempK = asNumber(getAttr(stage, prim, 'inputs:colorTemperature'))
      ?? asNumber(getAttr(stage, prim, 'colorTemperature'))
      ?? 6500;
    const k = kelvinToRGB(tempK);
    outColor = [outColor[0] * k[0], outColor[1] * k[1], outColor[2] * k[2]];
  }
  const castsShadows = asBool(getAttr(stage, prim, 'inputs:shadow:enable'))
    ?? asBool(getAttr(stage, prim, 'shadow:enable'))
    ?? true;
  return { color: outColor, intensity, castsShadows };
};

/**
 * Convert one UsdLux prim into a `RenderLight` (or environment for DomeLight).
 * Returns `{}` when the type is unrecognised.
 */
export const convertLight = (
  stage: Stage,
  prim: ComposedPrim,
  worldTransform: Mat4,
): LightConvertResult => {
  const id = nextLightId++;
  const base = baseFields(stage, prim);
  const baseLight = {
    id,
    color: base.color,
    intensity: base.intensity,
    castsShadows: base.castsShadows,
    shadowIndex: -1,
  };
  const tn = prim.typeName;

  switch (tn) {
    case 'SphereLight': {
      const radius = asNumber(getAttr(stage, prim, 'inputs:radius')) ?? asNumber(getAttr(stage, prim, 'radius')) ?? 0.5;
      const position = transformPoint(worldTransform, [0, 0, 0]);
      const range = Math.max(radius * 20, 8);
      return { light: { ...baseLight, type: 'point', position, range } };
    }
    case 'DistantLight': {
      const direction = norm(transformDir(worldTransform, [0, 0, -1]));
      return { light: { ...baseLight, type: 'directional', direction } };
    }
    case 'RectLight': {
      const width = asNumber(getAttr(stage, prim, 'inputs:width')) ?? 1;
      const height = asNumber(getAttr(stage, prim, 'inputs:height')) ?? 1;
      const position = transformPoint(worldTransform, [0, 0, 0]);
      const direction = norm(transformDir(worldTransform, [0, 0, -1]));
      const right = norm(transformDir(worldTransform, [1, 0, 0]));
      const up = norm(transformDir(worldTransform, [0, 1, 0]));
      return {
        light: {
          ...baseLight,
          type: 'area',
          position,
          direction,
          right,
          up,
          size: [width, height],
          shape: 'rect',
          range: 25,
        },
      };
    }
    case 'DiskLight': {
      const radius = asNumber(getAttr(stage, prim, 'inputs:radius')) ?? 0.5;
      const position = transformPoint(worldTransform, [0, 0, 0]);
      const direction = norm(transformDir(worldTransform, [0, 0, -1]));
      const right = norm(transformDir(worldTransform, [1, 0, 0]));
      const up = norm(transformDir(worldTransform, [0, 1, 0]));
      return {
        light: {
          ...baseLight,
          type: 'area',
          position,
          direction,
          right,
          up,
          size: [radius * 2, radius * 2],
          shape: 'disc',
          range: 25,
        },
      };
    }
    case 'CylinderLight': {
      const radius = asNumber(getAttr(stage, prim, 'inputs:radius')) ?? 0.5;
      const length = asNumber(getAttr(stage, prim, 'inputs:length')) ?? 1;
      const position = transformPoint(worldTransform, [0, 0, 0]);
      const direction = norm(transformDir(worldTransform, [1, 0, 0]));
      const right = norm(transformDir(worldTransform, [0, 1, 0]));
      const up = norm(transformDir(worldTransform, [0, 0, 1]));
      return {
        light: {
          ...baseLight,
          type: 'area',
          position,
          direction,
          right,
          up,
          size: [radius * 2, radius * 2],
          shape: 'cylinder',
          length,
          range: 25,
        },
      };
    }
    case 'DomeLight': {
      const file = asAssetPath(getAttr(stage, prim, 'inputs:texture:file'));
      const env: SceneEnvironment = {
        intensity: base.intensity,
        tint: base.color,
      };
      if (file) env.textureId = `usd:${file.authored}`;
      return {
        environment: env,
        light: { ...baseLight, type: 'dome', environmentTextureId: env.textureId, rotationY: 0 },
      };
    }
    default:
      return {};
  }
};
