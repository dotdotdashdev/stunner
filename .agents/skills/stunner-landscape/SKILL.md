---
name: stunner-landscape
description: Build or repair terrain and place objects on the ground in a Stunner scene. Use for heightmaps, landscape mesh displacement, terrain materials, ground height sampling, and scattering props or vegetation.
---

# Build terrain in Stunner

1. Use `createTerrain` from `@dotdotdash/stunner-core` for a heightmapped ground plane. Choose its world-space `width` and `depth`, then choose subdivision counts for the smallest terrain feature you need to preserve. Set `heightScale` and `heightBias` so the ground meets the scene's intended elevation. The source image is sampled across the whole terrain; surface material tiling is independent.
2. Await `createTerrain({ heightmapUrl, ... })` and add its returned `mesh` to `RenderScene.meshes`. The heightmap is baked into the geometry once, including updated normals and tangents. If the heightmap changes, build the replacement before swapping the scene. Discard a completion if the user has since picked a different terrain or removed the view.
3. For placement on the default origin-centered XZ plane, use `terrain.sampleHeight(x, z)` for the base Y and add the object's pivot offset. The sampler interpolates the baked heights and clamps outside coordinates to the terrain edge. Reject positions outside the footprint if placement should stay on the ground. If you transform the terrain mesh, convert between its original coordinates and world space when sampling and placing objects.
4. Start with one material and a handful of objects at known points. If the terrain is flat, verify the fetched heightmap, selected channel, and scale. If it looks stepped or noisy, compare the heightmap detail with mesh subdivision before increasing either. For many repeated objects, use Stunner's instancing and measure the scene on the intended device. Keep app-owned scattering and GPU simulation separate from terrain generation.
5. Verify that the ground lights correctly, objects sit at the intended heights across the footprint, and the terrain's geometry and texture budgets are acceptable at the target resolution.

## References

- Read `mesh-subdivision-and-displacement.md` in the installed `@dotdotdash/stunner-core` package's `documentation/` directory, or the [library topic](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/documentation/mesh-subdivision-and-displacement.md), for displacement channels and applying a heightmap to custom geometry.
- See the [terrain API source](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/src/terrain/Terrain.ts) for `TerrainOptions` and `TerrainResult`. Check those types against the installed package.
- The [Hills demo](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/hills/index.ts) demonstrates height bias, terrain materials, and placing grass with `sampleHeight`.
