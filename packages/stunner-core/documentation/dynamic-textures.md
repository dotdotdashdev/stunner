# Dynamic Textures

Agent target: render the scene from an offline camera into a texture, or draw
2D content (text, shapes) into a texture — then apply either to arbitrary scene
geometry via `material.textureIds`.

The [`stunner-dynamic-surfaces` skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-dynamic-surfaces) walks through a Canvas 2D label and an alternate-camera monitor in the same scene.

## Source of truth

- Types: `packages/stunner-core/src/renderer/mesh/SceneTypes.ts`
  - `DynamicTextureSource`, `DynamicRenderTargetSource`, `DynamicCanvasSource`,
    `DynamicTextureFormat`
- Registry integration: `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
  - `setScene()`, `renderView()`, `uploadCanvasDynamicTexture()`,
    `ensureDynamicTexture()`, `resolveMaterialDynamicView()`
- 2D drawing helper: `packages/stunner-core/src/texture/TextureCanvas.ts`
- Material helper: `packages/stunner-core/src/texture/DynamicTextureMaterial.ts`

## Overview

`RenderScene.dynamicTextures` is a `Record<string, DynamicTextureSource>` that
registers textures whose contents are managed by the renderer. Each entry is
referenced from a material via `material.textureIds[slot] = '<id>'`, exactly
like `textureLibrary` ids.

Two source kinds:

| Kind | Description |
|---|---|
| `'renderTarget'` | Scene rendered from an offline `Camera` into the texture each frame |
| `'canvas'` | CPU canvas / `ImageBitmap` uploaded once per `version` change |

## `kind: 'renderTarget'` — Render Texture (RTT)

Render the scene from an alternate `Camera` into a sampleable GPU texture.
Typical uses: security-camera monitors, in-scene screens, picture-in-picture.

```ts
import { Camera } from '@dotdotdash/stunner-core';
import type { RenderScene, DynamicRenderTargetSource } from '@dotdotdash/stunner-core';

const monitorCam = new Camera();
monitorCam.setLocation([5, 2, -3]);
monitorCam.lookAt([0, 0, 0]);

const scene: RenderScene = {
  meshes: [
    // ... scene content ...
    { geometry: screenGeom,
      material: createDynamicTextureMaterial({ textureId: 'cam0' }),
      transform: screenTransform },
  ],
  lights: [],
  dynamicTextures: {
    cam0: {
      kind: 'renderTarget',
      width: 1024,
      height: 576,
      camera: monitorCam,
      // Optional: clearColor, enabled, format
    } satisfies DynamicRenderTargetSource,
  },
};
```

Drive `monitorCam` each frame (e.g. in a `beforeFrame` hook or the app's update
loop). The renderer re-renders the scene from `monitorCam` and blits the result
into the `cam0` GPU texture before rendering the main view.

### Performance notes

- Each enabled RTT adds **one full scene render pass** (shadow map + G-buffer +
  post-processing + composite + blit). For 1–3 small RTTs the overhead is
  moderate; for many large RTTs the cost multiplies significantly.
- RTTs render the **main submitted scene** (the `scene` field on
  `DynamicRenderTargetSource` is reserved for a future phase).
- RTTs share the main view's G-buffer resolution (canvas × render scale) and
  blit the result to their own output size. Aspect ratio of the output is
  respected via `outputWidth`/`outputHeight` parameters to `renderView()`.

## `kind: 'canvas'` — 2D Canvas Texture

Upload the contents of a CPU canvas to a GPU texture whenever `version` changes.

### Using `TextureCanvas` (recommended)

`TextureCanvas` is a convenience wrapper that manages a 2D canvas, scales it
for high-DPI rendering, and exposes ergonomic drawing helpers.

The wrapper prefers an `HTMLCanvasElement` when `document` exists and falls back
to `OffscreenCanvas` otherwise. This matches the current implementation's
browser-side preference for a standard 2D canvas, which is important because
some iOS Safari 2D backends are known to misbehave for one-shot pixel reads.

```ts
import { TextureCanvas, createDynamicTextureMaterial } from '@dotdotdash/stunner-core';
import type { RenderScene } from '@dotdotdash/stunner-core';
import { createPlane } from '@dotdotdash/stunner-core/renderer/mesh/MeshFactory';
import { mat4Translation } from '@dotdotdash/stunner-core';

const label = new TextureCanvas({ width: 512, height: 256, pixelScale: 2 });

// Initial draw
label
  .clear('rgba(10,12,20,0.7)')
  .roundRect(8, 8, 496, 240, 24, { stroke: '#6cf', lineWidth: 4 })
  .text('Hello 3D UI', {
    x: 256, y: 128,
    align: 'center', baseline: 'middle',
    font: '600 48px system-ui, sans-serif',
  });

const scene: RenderScene = {
  meshes: [{
    geometry: createPlane({ width: 2, height: 1 }),
    material: createDynamicTextureMaterial({
      textureId: 'myLabel',
      slots: ['baseColor', 'emissive'],  // lit + glowing
      emissiveIntensity: 0.8,
    }),
    transform: mat4Translation(0, 1.5, -3),
  }],
  lights: [],
  dynamicTextures: { myLabel: label.toSource() },
};

// Later: animate the label
function onUpdate(counter: number) {
  label.draw((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(10,12,20,0.7)';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.font = '600 48px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Frame: ${counter}`, w / 2, h / 2);
  });
}
```

`label.toSource()` returns a **stable** object — register it once and leave it.
`version` is mutated in-place by `markDirty()` / `draw()`. The renderer
re-uploads only when `version` changes, so a static label uploads exactly once.

### `TextureCanvas` API

```ts
new TextureCanvas(options: TextureCanvasOptions)
```

| Option | Type | Default | Description |
|---|---|---|---|
| `width` | `number` | required | Logical width in pixels |
| `height` | `number` | required | Logical height in pixels |
| `pixelScale` | `number` | `1` | Backing canvas multiplier for HiDPI |
| `format` | `DynamicTextureFormat` | `'rgba8unorm-srgb'` | GPU format |
| `premultipliedAlpha` | `boolean` | `true` | Upload as premultiplied |

Instance methods (all drawing methods return `this` for chaining):

| Method | Description |
|---|---|
| `markDirty()` | Increment version; triggers re-upload next frame |
| `draw(fn)` | Run draw callback then `markDirty()` |
| `clear(color?)` | Clear to transparent or fill color; calls `markDirty()` |
| `text(value, opts)` | Draw text with optional word-wrap. Does NOT call `markDirty()` |
| `roundRect(x,y,w,h,r,opts)` | Draw rounded rect (fill/stroke). Does NOT call `markDirty()` |
| `toSource()` | Returns the stable `DynamicCanvasSource` for the scene registry |
| `dispose()` | Release references; remove id from `dynamicTextures` to free GPU memory |

### Raw canvas source

You can use any `HTMLCanvasElement`, `OffscreenCanvas`, or `ImageBitmap` directly:

```ts
const canvas = document.createElement('canvas');
canvas.width = 256; canvas.height = 256;
const ctx = canvas.getContext('2d')!;
ctx.fillStyle = '#ff0000';
ctx.fillRect(0, 0, 256, 256);

let version = 0;
const scene: RenderScene = {
  ...
  dynamicTextures: {
    myTex: { kind: 'canvas', source: canvas, version, format: 'rgba8unorm-srgb' },
  },
};

// Trigger re-upload after drawing:
version += 1;
scene.dynamicTextures!.myTex = { ...scene.dynamicTextures!.myTex, version };
```

## `createDynamicTextureMaterial()` — material helper

```ts
import { createDynamicTextureMaterial } from '@dotdotdash/stunner-core';

const mat = createDynamicTextureMaterial({
  textureId: 'myCanvas',       // id in RenderScene.dynamicTextures
  slots: ['baseColor'],        // 'baseColor' | 'emissive' (default: ['baseColor'])
  transparent: true,           // default true — enables premultiplied alpha blend
  emissiveIntensity: 1,        // multiplier when 'emissive' slot is used
  name: 'my-panel',            // debug label
});
```

Use `slots: ['emissive']` for a fully unlit panel (ignores all scene lighting;
the texture maps directly onto the surface). This also feeds bloom if the pixel
values are bright (> 1 in linear space).

Use `slots: ['baseColor', 'emissive']` for a panel that is both lit by the
scene and self-luminous — good for screens that glow into the environment.

## Interaction / picking

This library provides only textures. The application owns placement and
picking. Use:

- `Camera.rayFromViewport(x, y, viewportWidth, viewportHeight)` to unproject
  a pointer event into a world-space ray.
- Intersect the ray against the geometry that carries the dynamic-texture
  material (e.g. a `createPlane()` quad with a known transform).
- Convert the intersection UV to canvas coordinates to determine which region
  was clicked.

See `camera-and-controllers.md` for `rayFromViewport` / `projectWorldToViewport`
documentation, and the `stunner-demo/src/examples/crowd.ts` demo for a working
mesh-picking example.

## v1 limitations

- RTT renders the main submitted scene only. The `scene` field on
  `DynamicRenderTargetSource` is forward-compatible but not honored in v1.
- RTT post-processing (bloom, DOF, motion blur, emissive temporal accum) uses
  the main scene's render resolution and config; no per-RTT post tuning.
- Nested RTTs that sample each other see last-frame data where a circular
  dependency exists. No dependency sorting in v1.
- Canvas textures upload pixel-for-pixel from the CPU each frame a `version`
  change is detected. Very large canvases updated every frame have non-trivial
  upload cost; prefer `markDirty()` only on real content change.
- Mipmaps for dynamic textures are not generated; the texture appears crisp at
  its native resolution and bilinear-filtered when minified.
