# Canvas label and camera monitor

The example adds two panels to an existing `RenderScene`. Position the main camera in front of them, on the positive Z side, and point the monitor camera at the scene content you want to show. This assumes the app owns `scene` and uses the same `RendererEngine` for scene updates.

```ts
import {
  Camera,
  TextureCanvas,
  createDynamicTextureMaterial,
  createPlane,
  mat4Multiply,
  mat4RotationX,
  mat4Translation,
  type DynamicTextureSource,
  type RenderScene,
  type RendererEngine,
  type SceneMeshInstance,
} from '@dotdotdash/stunner-core';

export function addDisplays(engine: RendererEngine, scene: RenderScene) {
  const labelId = 'display:status';
  const monitorId = 'display:camera';
  const textures = (scene.dynamicTextures ??= {});
  if (labelId in textures || monitorId in textures) {
    throw new Error('Display texture IDs must be unique.');
  }

  const label = new TextureCanvas({ width: 512, height: 256 });
  let previousText: string | undefined;
  function setStatus(text: string) {
    if (text === previousText) return;
    label.draw((ctx, width, height) => {
      ctx.fillStyle = '#102030';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#ffffff';
      ctx.font = '32px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, width / 2, height / 2);
    });
    previousText = text;
  }
  setStatus('Ready');
  textures[labelId] = label.toSource();

  const monitorCamera = new Camera({ location: [5, 2, -3] });
  monitorCamera.lookAt([0, 0, 0]);
  monitorCamera.snapToTarget();
  const monitor: DynamicTextureSource = {
    kind: 'renderTarget',
    width: 512,
    height: 288,
    camera: monitorCamera,
    enabled: true,
  };
  textures[monitorId] = monitor;

  function panel(textureId: string, x: number, width: number, height: number): SceneMeshInstance {
    return {
      geometry: createPlane({ width, depth: height }),
      transform: mat4Multiply(mat4Translation(x, 1.5, -3), mat4RotationX(-Math.PI / 2)),
      material: createDynamicTextureMaterial({ textureId, slots: ['emissive'], transparent: false }),
    };
  }
  const labelMesh = panel(labelId, -1.1, 2, 1);
  const monitorMesh = panel(monitorId, 1.1, 2, 1.125);
  scene.meshes.push(labelMesh, monitorMesh);
  engine.setScene(scene);

  return {
    setStatus,
    setMonitorEnabled(enabled: boolean) { monitor.enabled = enabled; },
    dispose() {
      delete textures[labelId];
      delete textures[monitorId];
      scene.meshes = scene.meshes.filter((mesh) => mesh !== labelMesh && mesh !== monitorMesh);
      engine.setScene(scene);
      label.dispose();
    },
  };
}
```

Call `setStatus` from a state or event change. Pausing an already rendered monitor keeps the last image. If you add more monitors, avoid circular views unless a one-frame delay is acceptable. Call `dispose()` before replacing this scene, and drop the returned display controller after removal.
