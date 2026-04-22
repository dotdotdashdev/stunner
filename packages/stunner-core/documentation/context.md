# Engine Context For Coding Agents

This document is the canonical entry point for agents. Use it to choose the right topic document.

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

- Renderer setup and config:
	- `packages/stunner-core/documentation/renderer-configuration.md`
	- `packages/stunner-core/documentation/backend-selection-and-notifications.md`
	- `packages/stunner-core/documentation/runtime-controls-and-debug-views.md`
	- `packages/stunner-core/documentation/quality-matrix.md`
	- `packages/stunner-core/documentation/failover-policy.md`
- Frame pipeline and post stack:
	- `packages/stunner-core/documentation/webgpu-production-frame-pipeline.md`
	- `packages/stunner-core/documentation/webgl2-deferred-pipeline.md`
	- `packages/stunner-core/documentation/webgl2-reflections-probes-planar.md`
	- `packages/stunner-core/documentation/webgl2-injection-api.md`
	- `packages/stunner-core/documentation/render-graph.md`
	- `packages/stunner-core/documentation/render-graph-post-processing-pipeline.md`
	- `packages/stunner-core/documentation/material-transparency-refraction.md`
- Post effects:
	- `packages/stunner-core/documentation/anti-aliasing.md`
	- `packages/stunner-core/documentation/ambient-occlusion.md`
	- `packages/stunner-core/documentation/bloom.md`
	- `packages/stunner-core/documentation/emissive-effects.md`
	- `packages/stunner-core/documentation/depth-of-field.md`
	- `packages/stunner-core/documentation/color-grading-tone-mapping.md`
	- `packages/stunner-core/documentation/fog.md`
	- `packages/stunner-core/documentation/sky-and-environment.md`
	- `packages/stunner-core/documentation/water-simulation.md`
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
- glTF assets, animation, and rigging:
	- `packages/stunner-core/documentation/gltf-animation-and-rigging.md`
	- `packages/stunner-core/documentation/draco-addon.md`
- Mesh authoring helpers:
	- `packages/stunner-core/documentation/mesh-and-light-factories.md`
	- `packages/stunner-core/documentation/mesh-subdivision-and-displacement.md`
	- `packages/stunner-core/documentation/sky-and-environment.md`
- USD assets (`@stunner/usd` addon):
	- `packages/stunner-core/documentation/usd-package.md`
	- `packages/stunner-core/documentation/mesh-and-light-factories.md`
	- `packages/stunner-core/documentation/light-buffers.md`
	- `packages/stunner-core/documentation/camera-and-controllers.md`
	- `packages/stunner-core/documentation/quality-matrix.md`
- Camera/input:
	- `packages/stunner-core/documentation/camera-and-controllers.md`
- React integration:
	- `packages/stunner-core/documentation/stunner-react-renderer-hud-integration.md`
	- `packages/stunner-core/documentation/settings-io-api.md`
- Advanced external compute integration:
	- `packages/stunner-core/documentation/advanced/frame-hooks.md`
	- `packages/stunner-core/documentation/advanced/pass-injection.md`
	- `packages/stunner-core/documentation/advanced/compute-integration.md`
	- `packages/stunner-core/documentation/advanced/draw-sources.md`
	- `packages/stunner-core/documentation/advanced/agent-external-particles-workflow.md`
	- `packages/stunner-core/documentation/advanced/troubleshooting-external-integration.md`

## Agent Operating Rules

- Verify behavior against source code before changing implementation or docs.
- Preserve additive extension patterns and default-path stability.
- Prefer typed config and explicit APIs over ad hoc runtime state.
- Update only the topic docs affected by a change.
