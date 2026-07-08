// CameraConverter — UsdGeomCamera → Stunner `Camera`. Honours focalLength +
// horizontalAperture/verticalAperture, projection, clippingRange, focus
// distance, fStop, exposure (passed through `physicalAperture`).

import type { Stage } from '../Stage';
import type { ComposedPrim } from '../compose/PrimIndex';
import { Camera } from '@dotdotdash/stunner-core';
import { asNumber, asString, asTuple, getAttr } from './Values';
import type { Mat4 } from './Xformable';

export type CameraConvertResult = {
  name: string;
  primPath: string;
  camera: Camera;
};

/**
 * Build a `Camera` from a UsdGeomCamera prim and its world transform.
 * `aspectRatio` is required because USD only authors apertures, not aspect.
 */
export const convertCamera = (
  stage: Stage,
  prim: ComposedPrim,
  worldTransform: Mat4,
  aspectRatio: number,
  time?: number,
): CameraConvertResult => {
  const focalLength = asNumber(getAttr(stage, prim, 'focalLength', time)) ?? 50;
  const verticalAperture = asNumber(getAttr(stage, prim, 'verticalAperture', time)) ?? 24;
  const horizontalAperture = asNumber(getAttr(stage, prim, 'horizontalAperture', time)) ?? 36;
  const projection = (asString(getAttr(stage, prim, 'projection', time)) ?? 'perspective') as 'perspective' | 'orthographic';
  const clip = asTuple(getAttr(stage, prim, 'clippingRange', time));
  const near = clip ? clip[0]! : 0.1;
  const far = clip ? clip[1]! : 10000;
  const fStop = asNumber(getAttr(stage, prim, 'fStop', time));
  const focusDistance = asNumber(getAttr(stage, prim, 'focusDistance', time));
  const exposure = asNumber(getAttr(stage, prim, 'exposure', time));
  const shutterOpen = asNumber(getAttr(stage, prim, 'shutter:open', time));
  const shutterClose = asNumber(getAttr(stage, prim, 'shutter:close', time));
  const shutterAngle = (shutterOpen !== undefined && shutterClose !== undefined)
    ? Math.abs(shutterClose - shutterOpen) * 360
    : undefined;

  const fovYRadians = 2 * Math.atan(verticalAperture / (2 * focalLength));
  const orthoHeight = (verticalAperture / 10); // USD aperture is in tenths of scene units.

  // Decompose worldTransform into translation + Euler (rotation order ZYX).
  const m = worldTransform;
  const tx = m[12]!, ty = m[13]!, tz = m[14]!;
  // Camera looks down -Z; we extract Euler from the rotation portion.
  const r00 = m[0]!, r01 = m[4]!, r02 = m[8]!;
  const r10 = m[1]!, r11 = m[5]!, r12 = m[9]!;
  const r20 = m[2]!, r21 = m[6]!, r22 = m[10]!;
  void r01; void r02; void r10; void r11; void r12;
  const sy = Math.hypot(r00, r10);
  let pitch: number, yaw: number, roll: number;
  if (sy > 1e-6) {
    pitch = Math.atan2(-r20, sy);
    yaw = Math.atan2(r10, r00);
    roll = Math.atan2(r21, r22);
  } else {
    pitch = Math.atan2(-r20, sy);
    yaw = 0;
    roll = Math.atan2(-r12, r11);
  }

  const camera = new Camera({
    location: [tx, ty, tz],
    rotationEuler: [pitch, yaw, roll],
    fovYRadians,
    aspectRatio,
    near,
    far,
    projection,
    orthoHeight,
    physicalAperture: {
      focalLengthMm: focalLength,
      sensorWidthMm: horizontalAperture,
      ...(fStop !== undefined ? { fStop } : {}),
      ...(focusDistance !== undefined ? { focusDistance } : {}),
      ...(exposure !== undefined ? { exposure } : {}),
      ...(shutterAngle !== undefined ? { shutterAngle } : {}),
    },
  });
  return { name: prim.name, primPath: prim.path, camera };
};
