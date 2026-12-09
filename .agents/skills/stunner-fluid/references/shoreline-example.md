# Minimal shoreline

Connect this browser entry point to a canvas with a nonzero CSS size. A shallow slope crosses the waterline, giving the renderer scene depth from which to draw the foam band. The example uses only `@dotdotdash/stunner-core`.

```ts
import {
  Camera,
  FluidSurface,
  RendererEngine,
  createBox,
  createDefaultFluidMaterial,
  createDefaultMaterial,
  createRendererConfig,
  mat4Multiply,
  mat4RotationX,
  mat4Translation,
} from '@dotdotdash/stunner-core';

export async function startShoreline(canvas: HTMLCanvasElement) {
  const camera = new Camera({ location: [9, 5, 12] });
  camera.lookAt([0, 0, 0]);

  const water = new FluidSurface({
    size: 32,
    gridResolution: 128,
    height: 0,
    amplitude: 0.2,
    material: createDefaultFluidMaterial({ foamStrength: 0.45 }),
  });
  const engine = new RendererEngine(canvas, createRendererConfig('medium'), camera, {
    webGpuStages: [...water.stages],
  });

  function dispose() {
    engine.dispose();
    water.dispose();
  }

  engine.setScene({
    meshes: [{
      geometry: createBox({ width: 24, height: 0.5, depth: 12 }),
      material: createDefaultMaterial({ baseColor: [0.5, 0.37, 0.21, 1], roughness: 0.9 }),
      transform: mat4Multiply(mat4Translation(0, -0.25, -4), mat4RotationX(0.14)),
    }],
    lights: [{
      id: 1,
      type: 'directional',
      direction: [-0.5, -1, -0.5],
      color: [1, 1, 1],
      intensity: 3,
      castsShadows: false,
      shadowIndex: -1,
    }],
  });

  try {
    await engine.start();
    return { water, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
```

Show startup failures in the host app and call the returned `dispose()` before removing the canvas. To check the waterline, call `water.setOptions({ height: 0.2 })` and confirm the intersection moves up the slope. If the host can unmount before startup resolves, dispose the result as soon as it resolves on the stale mount. For a new size or grid resolution, restart with a newly constructed `FluidSurface` and its stages.
