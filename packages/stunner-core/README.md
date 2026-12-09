# @dotdotdash/stunner-core

High-performance cinematic WebGPU renderer for the web. Clustered PBR lighting,
full post-processing stack, dynamic textures, and a source-only TypeScript API
that bundles straight into your Vite or webpack app — no separate build step.

## Features

- **Clustered forward rendering** — 1000+ dynamic point/spot/directional lights
- **PBR G-buffer pipeline** — metallic-roughness, normal maps, emissive, AO
- **Post-processing stack** — FXAA, SMAA, bloom, depth of field, SSAO, fog, color grading, tone mapping, motion blur
- **Dynamic textures** — render-to-texture from an offline camera; Canvas 2D drawing into texture
- **glTF 2.0 loader** — meshes, materials, skins, morph targets, animations
- **Fluid simulation**, LOD, mesh subdivision/displacement, environment maps
- **Source-only TypeScript** — tree-shakes cleanly through Vite/webpack

## Requirements

Serve the app over HTTPS or localhost and use a browser and OS with WebGPU enabled. `RendererEngine.start()` reports initialization failures such as a missing GPU adapter. [WebGPU browser support](https://caniuse.com/webgpu) · [Secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)

## Install

```bash
npm install @dotdotdash/stunner-core
```

Optional addons:

```bash
npm install @dotdotdash/stunner-draco       # Draco-compressed glTF
npm install @dotdotdash/stunner-gsplat      # Gaussian splat load and render
npm install @dotdotdash/stunner-usd fflate  # USD / USDZ loader
npm install @dotdotdash/stunner-react       # React HUD component
```

## Quick start

Add `<canvas id="scene" style="display: block; width: 100%; height: 400px"></canvas>` to your page, then run this TypeScript from a browser entry point:

```ts
import {
  Camera,
  RendererEngine,
  createBox,
  createDefaultMaterial,
  createRendererConfig,
  type RenderScene,
} from '@dotdotdash/stunner-core';

const scene: RenderScene = {
  meshes: [{ geometry: createBox(), material: createDefaultMaterial({ baseColor: [0.15, 0.55, 0.9, 1] }) }],
  lights: [{
    id: 1,
    type: 'directional',
    direction: [-0.5, -1, -0.5],
    color: [1, 1, 1],
    intensity: 3,
    castsShadows: false,
    shadowIndex: -1,
  }],
};

const canvas = document.querySelector<HTMLCanvasElement>('#scene');
if (!canvas) throw new Error('Missing #scene canvas');

const camera = new Camera({ location: [2, 1.5, 4] });
camera.lookAt([0, 0, 0]);

const engine = new RendererEngine(canvas, createRendererConfig('medium'), camera);
engine.setScene(scene);

try {
  await engine.start();
} catch (error) {
  engine.dispose();
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = 'Unable to start Stunner. Use a browser with WebGPU over HTTPS or localhost.';
  canvas.replaceWith(message);
  console.error(error);
}

// In an app, call engine.dispose() before removing the canvas.
```

Stunner ships TypeScript source. Import from `@dotdotdash/stunner-core` and let your bundler compile it. In a TypeScript project, add `@webgpu/types` to the compiler's `types` if the browser GPU types are missing. Use an ES module target that supports top-level `await` for this example, or put startup in an async function.

## Agent Skills

Stunner 0.5.0 introduces 14 agent skills, including setup, React integration, asset loading, custom rendering, picking with projected labels, and GPU compute. Install skills from GitHub in the app project where your coding agent works. For a first scene:

```sh
npx skills add dotdotdashdev/stunner --skill stunner-setup
```

Then try “Use `stunner-setup` to add a lit Stunner scene to this project.” See the [full skill catalog](https://github.com/dotdotdashdev/stunner#agent-skills) to choose a workflow. The npm package includes the API docs and [engine context index](documentation/context.md) for the installed renderer version.

## Documentation

Full API and architecture documentation ships inside the package under
`node_modules/@dotdotdash/stunner-core/documentation/`. Start with `context.md` for a
routing guide to all topics.

## License

MIT
