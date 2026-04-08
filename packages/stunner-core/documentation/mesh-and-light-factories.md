# MeshFactory And LightFactory

Agent target: quickly assemble procedural scene geometry and starter light rigs for tests, demos, and synthetic scenes.

## Source of truth

- `packages/stunner-core/src/renderer/mesh/MeshFactory.ts`
- `packages/stunner-core/src/renderer/lights/LightFactory.ts`
- `packages/stunner-core/src/renderer/mesh/SceneTypes.ts`
- `packages/stunner-core/src/renderer/mesh/MaterialTypes.ts`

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

These geometries can be used for both:

- `RenderScene.meshes` (`SceneMeshInstance`)
- `RenderScene.instancedMeshes` (`SceneInstancedMesh`)

## MeshFactory usage pattern

1. Create geometry from MeshFactory.
2. Create a material via `createDefaultMaterial` (or custom `PbrMaterial`).
3. Attach transform matrix (`mat4Translation`, `mat4Scale`, `mat4Multiply`, and so on).
4. Push into `scene.meshes` or `scene.instancedMeshes`.

```ts
import { createSphere } from '@stunner/core/renderer/mesh/MeshFactory';
import { createDefaultMaterial } from '@stunner/core/renderer/mesh/MaterialTypes';
import { mat4Translation, type RenderScene } from '@stunner/core/renderer/mesh/SceneTypes';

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

Use this for:

- smoke tests
- visuals without custom authored lights
- fallback scene bootstrapping

## LightFactory usage pattern

```ts
import { createExampleLights } from '@stunner/core/renderer/lights/LightFactory';

const lights = createExampleLights(rendererConfig);

applyScene({
  meshes,
  lights,
});
```

## Practical guidance

- Prefer geometry parameters over extreme transform scaling when practical (for example a wider box via `createBox({ width })`).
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
