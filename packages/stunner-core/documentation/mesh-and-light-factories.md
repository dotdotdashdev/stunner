# MeshFactory And LightFactory

Agent target: quickly assemble procedural scene geometry and starter light rigs for tests, demos, and synthetic scenes.

## Source of truth

- `packages/stunner-core/src/renderer/mesh/MeshFactory.ts`
- `packages/stunner-core/src/renderer/lights/LightFactory.ts`
- `packages/stunner-core/src/renderer/mesh/SceneTypes.ts`
- `packages/stunner-core/src/renderer/mesh/MaterialTypes.ts`
- `packages/stunner-core/src/renderer/lights/LightTypes.ts`
- `packages/stunner-core/src/sky/SkySphere.ts` (sky-sphere mesh factory)

Related topic docs:

- `packages/stunner-core/documentation/sky-and-environment.md`
- `packages/stunner-core/documentation/mesh-subdivision-and-displacement.md`
- `packages/stunner-core/documentation/math-library.md`

## MeshFactory overview

`MeshFactory` returns `MeshGeometry` records with the engine vertex layout:

- position (`vec3`)
- normal (`vec3`)
- uv (`vec2`)
- tangent (`vec4`, `w` = handedness)

Available builders:

- `createSphere(options)`
- `createBox(options)`
- `createPlane(options)`
- `createCircle(options)`
- `createCylinder(options)`
- `createCapsule(options)`
- `createCone(options)`
- `createDome(options)`
- `createTorus(options)`

These geometries can be used for both:

- `RenderScene.meshes` (`SceneMeshInstance`)
- `RenderScene.instancedMeshes` (`SceneInstancedMesh`)

## MeshFactory option behavior

Segment options are clamped internally to safe minimums:

- sphere:
  - `widthSegments >= 3`
  - `heightSegments >= 2`
- box:
  - `widthSegments >= 1`
  - `heightSegments >= 1`
  - `depthSegments >= 1`
- plane:
  - `widthSegments >= 1`
  - `depthSegments >= 1`
- circle:
  - `radialSegments >= 3`
  - `ringSegments >= 1`
- cylinder:
  - `radialSegments >= 3`
  - `heightSegments >= 1`
- capsule:
  - `radialSegments >= 3`
  - `heightSegments >= 1`
- cone:
  - `radialSegments >= 3`
  - `heightSegments >= 1`
- dome:
  - `latitudeSegments >= 1`
  - `longitudeSegments >= 3`
- torus:
  - `radialSegments >= 3`
  - `tubularSegments >= 3`

Every factory option type accepts an optional `tessellationFactor`
(defaults to `1`). The factor is multiplied into each segment count
before the per-shape minimum clamp via the shared
`applyTessellationFactor` helper, so passing
`RendererConfig.performance.lod.tessellationFactor` (e.g. `0.5`) halves
authored detail without dropping below the safe minimum. See
`lod.md`.

Cylinder-specific behaviors:

- `topRadius = 0` produces a cone (as an alternative to the dedicated
  `createCone` builder below — both are valid; `createCylinder` with
  `topRadius = 0` keeps a flat base/side seam consistent with a cylinder,
  while `createCone` is a purpose-built builder with its own
  `baseRadius`/`peakRadius` options).
- `openEnded = true` skips cap generation.

Additional primitive notes:

- `createCapsule({ radius, height, heightSegments, radialSegments })` — a
  cylindrical body of length `max(0, height - radius * 2)` capped by two
  simplified (flattened, not true-sphere) hemispherical caps. `openEnded`
  is not supported (a capsule is always closed).
- `createCone({ baseRadius, peakRadius, height, heightSegments,
  radialSegments })` — like `createCylinder`, but always capped; set
  `peakRadius = 0` (the default) for a traditional pointed cone, or a
  positive value for a frustum. No `openEnded` option.
- `createDome({ radius, latitudeSegments, longitudeSegments })` — an
  upward-facing hemisphere (`latitude` spans 0 to 90 degrees), distinct
  from `createSkySphere` (a full inverted sphere for equirectangular sky
  panoramas; see below).
- `createTorus({ tubeRadius, ringRadius, sectorAngle, radialSegments,
  tubularSegments })` — `sectorAngle` (degrees, default `360`) allows a
  partial ring (e.g. a half-torus arc).

## Sky-sphere factory

`createSkySphere(options)` (from `@dotdotdash/stunner-core/sky` or `@dotdotdash/stunner-core`) returns a `SceneMeshInstance` for a giant inverted UV-sphere with an emissive equirectangular panorama material. Use it to attach a textured sky to `scene.meshes` alongside (or instead of) the renderer's procedural sky. Full options surface is documented in `sky-and-environment.md`.

## CPU-side displacement

`MeshDisplacement.ts` exports `subdivideGeometry`, `applyImageDisplacement`, `applyHeightDisplacement`, `recomputeFlatNormals`, and `loadDisplacementImage` for baking subdivision and image-based displacement into engine geometry before submission. See `mesh-subdivision-and-displacement.md`.

## MeshFactory usage pattern

1. Create geometry from MeshFactory.
2. Create a material via `createDefaultMaterial` (or custom `PbrMaterial`).
3. Attach transform matrix (`mat4Translation`, `mat4Scale`, `mat4Multiply`, and so on).
4. Push into `scene.meshes` or `scene.instancedMeshes`.

```ts
import { createSphere } from '@dotdotdash/stunner-core/renderer/mesh/MeshFactory';
import { createDefaultMaterial } from '@dotdotdash/stunner-core/renderer/mesh/MaterialTypes';
import { mat4Translation, type RenderScene } from '@dotdotdash/stunner-core/renderer/mesh/SceneTypes';

const mesh = {
  geometry: createSphere({ radius: 1.2, widthSegments: 48, heightSegments: 24 }),
  material: createDefaultMaterial({
    name: 'demo-sphere',
    baseColor: [0.85, 0.85, 0.9, 1],
    roughness: 0.2,
    metallic: 0.9,
  }),
  transform: mat4Translation(0, 1.2, -8),
};

const scene: RenderScene = {
  meshes: [mesh],
  lights: [],
};
```

## LightFactory overview

`createExampleLights(config)` builds a budget-aware demo rig from renderer config caps:

- directional lights
- point lights
- spot lights
- area lights

Counts are clamped to configured maximums.

`RenderLight` variants (`packages/stunner-core/src/renderer/lights/LightTypes.ts`):

- `'point'`
- `'spot'`
- `'directional'`
- `'area'` with `shape: AreaLightShape` (`'rect' | 'disc' | 'cylinder'`); `cylinder` requires a `length` along `direction`.
- `'dome'` — image-based environment lighting. Authored by USD `UsdLuxDomeLight` and surfaced as `RenderScene.environment` (a `SceneEnvironment` record), not as an entry in `RenderScene.lights`. See `sky-and-environment.md`.

Current internal request counts in `createExampleLights(config)`:

- directional: `1`
- point: `6`
- spot: `2`
- area: `2`

Clamp budgets used:

- `config.lights.maxDirectionalLights`
- `config.lights.maxPointLights`
- `config.lights.maxSpotLights`
- `config.lights.maxAreaLights`

Use this for:

- smoke tests
- visuals without custom authored lights
- fallback scene bootstrapping

## LightFactory usage pattern

```ts
import { createExampleLights } from '@dotdotdash/stunner-core/renderer/lights/LightFactory';

const lights = createExampleLights(rendererConfig);

applyScene({
  meshes,
  lights,
});
```

## Custom light arrays with MeshFactory geometry

Use `createExampleLights` for quick defaults, then switch to explicit `RenderLight[]` definitions for deterministic authored scenes.

```ts
import { createBox } from '@dotdotdash/stunner-core/renderer/mesh/MeshFactory';
import { createDefaultMaterial } from '@dotdotdash/stunner-core/renderer/mesh/MaterialTypes';

const mesh = {
  geometry: createBox({ width: 1, height: 1, depth: 1 }),
  material: createDefaultMaterial({ name: 'lit-box', roughness: 0.35, metallic: 0.85 }),
};

const lights = [
  {
    id: 1,
    type: 'directional' as const,
    color: [1, 0.97, 0.9] as [number, number, number],
    intensity: 1.1,
    direction: [0.3, -1, -0.25] as [number, number, number],
    castsShadows: true,
    shadowIndex: 0,
  },
  {
    id: 2,
    type: 'point' as const,
    color: [0.45, 0.7, 1] as [number, number, number],
    intensity: 22,
    position: [2.5, 2.0, -6.5] as [number, number, number],
    range: 10,
    castsShadows: false,
    shadowIndex: -1,
  },
];

applyScene({
  meshes: [mesh],
  lights,
});
```

## Practical guidance

- Prefer geometry parameters over extreme transform scaling when practical (for example a wider box via `createBox({ width })`).
- `createExampleLights` is ideal for fast visual sanity checks, but production scenes should usually provide curated light arrays.
- Non-uniform scales are supported for MeshFactory geometry in current shader paths; normals use inverse-transpose transform handling.
- For shiny materials (`roughness <= 0.2`), keep normals and tangents intact and avoid mutating raw interleaved vertex buffers unless you also preserve the declared layout.
- Transparent meshes (`material.transparent = true`) follow the transparent scene pass behavior documented in `material-transparency-refraction.md`.

## Troubleshooting checklist

- If a primitive looks flat or incorrectly lit:
  - Verify `baseColor.a`, `metallic`, `roughness`, and `directionalLightingEnabled`.
  - Verify material texture slots are valid URLs or texture-library IDs.
  - Confirm transforms are valid finite matrices.
- If normal-map details look incorrect:
  - Confirm tangent-space normal map conventions and material `textures.normal` assignment.
  - Confirm geometry includes tangent data in the standard vertex layout.
