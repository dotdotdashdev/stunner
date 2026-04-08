# WebGL2 Reflections (Probes + Planar)

Agent target: configure and reason about the WebGL2 deferred fallback reflection stage that uses local probes and planar descriptors.

## Source of truth

- `packages/stunner-core/src/renderer/mesh/SceneTypes.ts`
- `packages/stunner-core/src/renderer/webgl2/WebGl2DeferredPipeline.ts`
- `packages/stunner-core/src/renderer/webgl2/passes/ReflectionsPass.ts`
- `packages/stunner-core/src/renderer/webgl2/shaders/reflections.frag.glsl.ts`

## Scope and intent

- This stage is a WebGL2 fallback reflection enhancement for metallic surfaces.
- It is not SSR and does not perform depth ray marching.
- It blends reflections after `CompositePass` and before anti-aliasing.

## Scene fields

`RenderScene` exposes optional descriptors:

- `reflectionProbes`
  - `position: [number, number, number]`
  - `radius: number`
  - `strength?: number` (default `0.45`)
  - `tint?: [number, number, number]` (default `[1, 1, 1]`)
- `planarReflections`
  - `normal: [number, number, number]`
  - `offset: number` using plane equation `dot(normal, worldPosition) + offset = 0`
  - `fadeStart?: number` (default `0.15`)
  - `fadeEnd?: number` (default `3.0`)
  - `strength?: number` (default `0.6`)

Limits in current implementation:

- Up to 4 probes per frame.
- Up to 2 planar descriptors per frame.

## Runtime behavior

- The pass reads:
  - composited scene color
  - G-buffer albedo/metallic
  - G-buffer normal/roughness
  - world position
  - depth
- Reflection intensity is biased toward metallic + smoother surfaces and Fresnel response.
- Sky pixels are excluded from reflection blending.
- Probe and planar contributions are accumulated and blended back into source color.
- When both descriptor lists are empty, the pass behaves as copy-through (source color preserved).

## Pipeline position

- Lighting -> AO -> Bloom -> Emissive -> DoF -> Motion Blur -> Composite -> Reflections -> Anti-Aliasing -> Present

## Practical notes

- Use probes for broad local reflection influence zones near metallic objects.
- Use planar descriptors for hero flat reflectors (floors, polished slabs).
- Tune `strength` conservatively first, then expand probe radius/fade ranges.

## Limitations

- This approach is view-dependent and samples the currently composited scene texture.
- Off-screen scene regions are not captured.
- It is an approximation intended for the WebGL2 fallback path.