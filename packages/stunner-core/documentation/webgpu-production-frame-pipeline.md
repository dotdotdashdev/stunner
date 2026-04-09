# WebGPU Frame Pipeline

Agent target: understand the active WebGPU render and post stack implementation.

## Source of truth

- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`

## High-level flow

1. Scene prepass writes scene targets (color/normal/material/depth), with optional MSAA resolve controlled by `antiAliasing.webgpuMsaaSamples`.
2. Optional external stages execute at configured injection points.
3. Post stack runs AO, bloom, DoF, motion blur, light shafts, and emissive accumulation stages (config-gated where applicable).
4. Composite/color-grading pass writes to an intermediate texture, applying grading, fog/environment shaping, and debug-view routing.
5. Final present stage writes to canvas using `antiAliasing.mode`:
	- `none`: direct present (`webgpu-present`)
	- `fxaa`: fullscreen FXAA (`webgpu-fxaa`)
	- `smaa`: single-pass SMAA-style filter (`webgpu-smaa`)

## Scene pass detail

- Opaque and transparent meshes run in separate scene pipelines.
- Transparent meshes are depth-sorted back-to-front before draw submission.
- Transparent meshes do not cast shadow-map geometry in the WebGPU path.
- In transparent scene passes, only color is alpha-blended; normal/material targets are written unblended so transmission/refraction metadata remains intact for composite.
- Scene and instanced scene shaders now use NaN-safe vector normalization for world normal, tangent, bitangent, view vector, and key-light direction.
	This prevents black-output regressions on assets that contain degenerate normal or tangent data.

## Composite dielectric behavior

- Composite reads `normal.w` as transmission strength and unpacks refraction data from `matBuf.x`.
- For transparent dielectric materials, the shader mixes:
	- Fresnel-weighted reflection (probe/planar-driven)
	- Screen-space refraction of scene color behind the surface
- Refraction march quality depends on packed material params:
	- `ior`
	- `refractionSteps`
	- `refractionDepthBias`

## Clustered lighting

- The scene pass evaluates per-cluster light lists built by `assignLightsToClusters()` from `ClusterAssignment.ts`.
- `WebGpuPostGraph.buildClusteredLightingData()` transforms scene point/spot/area lights into view space, calls `assignLightsToClusters` with `zPolicy: 'hybrid-log'` and FOV projection parameters, and packs results into `Uint32Array` storage buffers matching the WGSL `array<vec2u>` cluster record layout.
- Cluster storage buffers grow on demand; reallocation increments an internal version counter that triggers scene bind group rebuild.

## Resource lifecycle

- `WebGpuPostGraph` exposes a `dispose()` method that destroys all GPU textures (render targets, shadow maps, defaults, cached textures), GPU buffers (uniform, cluster, light, shadow, instance, rig palette), and nulls bind group references.
- `RendererEngine.dispose()` calls `WebGpuPostGraph.dispose()` automatically.
- Async texture load callbacks are guarded with a `disposed` flag to prevent writes to destroyed resources.

## Extensibility points

- Stage injection: `pre-scene`, `pre-post`, `pre-composite`
- Stage failure policy: `skip-stage` or `fail-fast`
- Stage resource contracts: optional read/write validation

## Agent guidance

- Treat this file as canonical for pass ordering and resource naming.
- If an asset appears fully black only on WebGPU while geometry and animation are present, inspect vector normalization and material-buffer values first before tuning post settings.
