import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from './Camera.ts';

test('snaps the displayed position once it is within the configured distance threshold', () => {
  const camera = new Camera({
    location: [0, 0, 0],
    rotationEuler: [0, 0, 0],
    positionInterpolationSpeed: 0.1,
    positionInterpolationDistanceThreshold: 0.01,
  });

  camera.setLocation([0.005, 0, 0]);
  camera.advanceInterpolation(1 / 60);

  assert.deepEqual(camera.getDisplayLocation(), [0.005, 0, 0]);
});

test('snaps the displayed forward state once it is within the configured distance threshold', () => {
  const camera = new Camera({
    location: [0, 0, 0],
    rotationEuler: [0, 0, 0],
    forwardInterpolationSpeed: 0.1,
    forwardInterpolationDistanceThreshold: 0.01,
  });

  camera.setRotationEuler([0.005, 0, 0]);
  camera.advanceInterpolation(1 / 60);

  assert.deepEqual(camera.getDisplayRotationEuler(), [0.005, 0, 0]);
});
