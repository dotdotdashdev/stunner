---
name: stunner-sky
description: Set up or repair the visible sky and reflection environment in a Stunner scene. Use for procedural skies, textured panoramas, sun and moon placement, horizon blending, and matching reflections to a backdrop.
---

# Set up a sky in Stunner

1. Choose the backdrop. For a procedural sky, keep `RendererConfig.environment.skyEnabled` on and tune the horizon and above/below horizon colors. The procedural sun disk follows the renderer key light. Set its visibility and emissive behavior through `globalIllumination`, and check `scene.keyLightDirection` before tuning azimuth and elevation because the scene override takes precedence.
2. For a photographic backdrop, register an equirectangular image in `scene.textureLibrary` and add `createSkySphere({ textureId, radius })` to `scene.meshes`. Choose a radius that encloses the intended view while keeping the visible sphere within the camera's far clip throughout its travel. Begin with a fully opaque panorama and verify its orientation before adjusting `blendAmount` or `blendMode` to show the procedural sky through it. Use `useTextureAlpha` only when the image's alpha is meant to affect the result and the installed version supports the option.
3. Configure reflections separately. For matching reflections, set `scene.environmentMap = { textureId, intensity }` with the panorama ID and keep the needed reflection path enabled. The WebGPU renderer uses this map as a fallback outside probe or planar coverage. A visible sky sphere does not configure reflections, and `scene.environment` metadata such as a USD dome light is not a substitute for the WebGPU reflection map. Check the active renderer before promising image-based lighting from that metadata.
4. For a separate moon, sun, or cloud card, create a `SkyBillboard` with its own material and place its `mesh` in the scene. For a sky sphere, put the card inside the sphere and within the camera clip range. Call `update(cameraLocation)` from the renderer's `beforeFrame` hook to keep it facing the camera. Avoid sharing the billboard material with other meshes because the constructor changes its blend and sidedness flags.
5. Verify the backdrop from the full camera path, including horizon and pole views. If matching reflections matter, inspect a reflective object against the backdrop. Check for clipping, unexpected texture alpha, or a second sun baked into the panorama before changing exposure or post effects.

## References

- Read `sky-and-environment.md` in the installed core package's `documentation/` directory, or the [library topic](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/documentation/sky-and-environment.md), for sky config and the reflection map. Verify version-sensitive options against the installed types.
- The [Spacecraft demo](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/spacecraft.ts) uses the same panorama for the visible sphere and reflection fallback. The [Hills demo](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/hills/index.ts) shows a separate moon billboard.
