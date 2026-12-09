# Engine Context For Coding Agents

This document is the canonical entry point for agents. Use it to choose the right topic document.

## Agent Skills

Stunner 0.5.0 introduces a [catalog of 14 agent skills](https://github.com/dotdotdashdev/stunner#agent-skills). Use the skill named in the task index below for workflow guidance and open the corresponding topic docs for API details. Skills may include small references or runnable examples.

In a Stunner source checkout, the skills live under `.agents/skills/`. In an app that installs Stunner from npm, install the relevant skill from GitHub in the app project. For example:

```sh
npx skills add dotdotdashdev/stunner --skill stunner-picking
```

If a skill is unavailable, use the topic docs directly. Prefer the docs shipped with the installed npm package when working in a consumer app, and verify version-sensitive APIs against that package's exports and types.

## Documentation Policy

- Source of truth is the set of separate topic documents in `packages/stunner-core/documentation/` and `packages/stunner-core/documentation/advanced/`.
- Do not depend on a concatenated full-context document.
- Load only the documents needed for the current task.

## Primary Runtime Entry Points

- App shell (demo-owned): `stunner-demo/src/App.tsx`
- Renderer host (demo-owned): `stunner-demo/src/components/CanvasStage.tsx`
- Engine core: `packages/stunner-core/src/renderer/RendererEngine.ts`
- WebGPU pipeline: `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`

## Read-By-Task Index

Use this routing table before editing code:

- Renderer setup and config (`stunner-setup`):
	- `packages/stunner-core/documentation/renderer-configuration.md`
	- `packages/stunner-core/documentation/renderer-lifecycle-and-notifications.md`
- Rendering diagnostics and performance (`stunner-diagnose`):
	- `packages/stunner-core/documentation/runtime-controls-and-debug-views.md`
	- `packages/stunner-core/documentation/renderer-metrics.md`
	- `packages/stunner-core/documentation/quality-matrix.md`
	- `packages/stunner-core/documentation/failover-policy.md`
	- `packages/stunner-core/documentation/performance-controls.md`
	- `packages/stunner-core/documentation/lod.md`
- Frame pipeline and post stack:
	- `packages/stunner-core/documentation/webgpu-production-frame-pipeline.md`
	- `packages/stunner-core/documentation/render-graph.md`
	- `packages/stunner-core/documentation/render-graph-post-processing-pipeline.md`
	- `packages/stunner-core/documentation/material-transparency-refraction.md`
- Post effects and cinematic look (`stunner-cinematic`):
	- `packages/stunner-core/documentation/anti-aliasing.md`
	- `packages/stunner-core/documentation/ambient-occlusion.md`
	- `packages/stunner-core/documentation/bloom.md`
	- `packages/stunner-core/documentation/emissive-effects.md`
	- `packages/stunner-core/documentation/depth-of-field.md`
	- `packages/stunner-core/documentation/color-grading-tone-mapping.md`
	- `packages/stunner-core/documentation/fog.md`
- Custom fullscreen post-processing (`stunner-custom-post`):
	- `packages/stunner-core/documentation/webgpu-production-frame-pipeline.md`
	- `packages/stunner-core/documentation/advanced/pass-injection.md`
- Lighting and clustering:
	- `packages/stunner-core/documentation/light-buffers.md`
	- `packages/stunner-core/documentation/mesh-and-light-factories.md`
	- `packages/stunner-core/documentation/cluster-grid.md`
	- `packages/stunner-core/documentation/cluster-assignment.md`
	- `packages/stunner-core/documentation/clustered-lighting-integration.md`
- Shadows:
	- `packages/stunner-core/documentation/shadow-configuration.md`
	- `packages/stunner-core/documentation/directional-shadow-cascades.md`
	- `packages/stunner-core/documentation/spot-point-shadow-mapping.md`
	- `packages/stunner-core/documentation/shadow-filtering-overrides.md`
- glTF assets, animation, and rigging (`stunner-load-assets`):
	- `packages/stunner-core/documentation/gltf-animation-and-rigging.md`
	- `packages/stunner-core/documentation/draco-addon.md`
- Landscape and mesh authoring (`stunner-landscape`):
	- `packages/stunner-core/documentation/mesh-and-light-factories.md`
	- `packages/stunner-core/documentation/mesh-subdivision-and-displacement.md`
	- `packages/stunner-core/documentation/math-library.md`
	- [Terrain API source](../src/terrain/Terrain.ts)
- Procedural sky, sky spheres, and environment reflections (`stunner-sky`):
	- `packages/stunner-core/documentation/sky-and-environment.md`
- Fluid surfaces, waves, and shoreline foam (`stunner-fluid`):
	- `packages/stunner-core/documentation/fluid-simulation.md`
- Dynamic textures for in-scene text, 2D drawing, camera monitors, and picture-in-picture (`stunner-dynamic-surfaces`):
	- `packages/stunner-core/documentation/dynamic-textures.md`
- USD assets (`stunner-load-assets`, `@dotdotdash/stunner-usd` addon):
	- `packages/stunner-core/documentation/usd-package.md`
- Gaussian splats (`stunner-gsplat`, `@dotdotdash/stunner-gsplat` addon):
	- `packages/stunner-core/documentation/gsplat-package.md`
	- `packages/stunner-core/documentation/mesh-and-light-factories.md`
	- `packages/stunner-core/documentation/light-buffers.md`
	- `packages/stunner-core/documentation/camera-and-controllers.md`
	- `packages/stunner-core/documentation/quality-matrix.md`
- Camera navigation and playback (`stunner-camera`):
	- `packages/stunner-core/documentation/camera-and-controllers.md`
- Object picking and labels that follow a model (`stunner-picking`):
	- `packages/stunner-core/documentation/camera-and-controllers.md`
	- [Crowd picking and bubble implementation](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/components/CanvasStage.tsx)
- React integration (`stunner-react`):
	- `packages/stunner-core/documentation/stunner-react-renderer-hud-integration.md`
	- `packages/stunner-core/documentation/react-canvas-lifecycle.md`
	- `packages/stunner-core/documentation/settings-io-api.md`
- GPU compute and external instance buffers (`stunner-compute`):
	- `packages/stunner-core/documentation/advanced/frame-hooks.md`
	- `packages/stunner-core/documentation/advanced/pass-injection.md`
	- `packages/stunner-core/documentation/advanced/compute-integration.md`
	- `packages/stunner-core/documentation/advanced/draw-sources.md`
	- `packages/stunner-core/documentation/advanced/agent-external-particles-workflow.md`
	- `packages/stunner-core/documentation/advanced/troubleshooting-external-integration.md`

## Dynamic Textures — Quick Reference

`RenderScene.dynamicTextures: Record<string, DynamicTextureSource>` — register textures managed by the renderer. Reference from any material slot via `material.textureIds[slot] = '<id>'`, identical to `textureLibrary` ids.

**Source kinds** (`src/renderer/mesh/SceneTypes.ts`):

| Kind | When to use | Frame cost |
|---|---|---|
| `'renderTarget'` | In-scene screen, security cam, PiP — renders scene from an offline `Camera` | +1 full render pass per enabled entry |
| `'canvas'` | 2D labels, HUD overlays, dynamic signage — CPU canvas copied to GPU when `version` changes | CPU→GPU upload once per dirty frame |

**Render-to-texture** — supply `{ kind: 'renderTarget', camera: Camera, width, height, enabled?, clearColor?, format? }`. Drive the camera each frame from the app update loop. Set `enabled: false` to skip render-to-texture updates while retaining the allocated target.

**Canvas 2D** — use `TextureCanvas` (`src/texture/TextureCanvas.ts`):
- `new TextureCanvas({ width, height, pixelScale? })` allocates the backing canvas.
- `toSource()` returns a **stable** `DynamicCanvasSource` — register it once; do not replace the object.
- `draw(fn)` runs a draw callback then calls `markDirty()` automatically.
- `clear(color?)`, `text(value, opts)`, `roundRect(x,y,w,h,r,opts?)` — composable drawing helpers.
- Static content uploads exactly once. Only call `markDirty()` when content actually changes.

**Material factory** — `createDynamicTextureMaterial({ textureId, slots?, transparent?, emissiveIntensity? })` (`src/texture/DynamicTextureMaterial.ts`):
- `slots: ['baseColor']` — lit surface (default).
- `slots: ['emissive']` — fully unlit / self-luminous panel; feeds bloom if values exceed 1.
- `slots: ['baseColor', 'emissive']` — lit and self-luminous simultaneously.

**Picking** — the library provides textures only; placement and hit-testing are app-owned. Use `Camera.rayFromViewport` to unproject pointer events and intersect against geometry manually.

**v1 constraints** — RTT renders the main submitted scene (the `scene` field on `DynamicRenderTargetSource` is reserved). No per-RTT post-processing config. Circular RTT references see last-frame data. No automatic mipmap generation for dynamic textures.

## Agent Operating Rules

- Verify behavior against source code before changing implementation or docs.
- Preserve additive extension patterns and default-path stability.
- Prefer typed config and explicit APIs over ad hoc runtime state.
- Update only the topic docs affected by a change.

