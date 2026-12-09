---
name: stunner-fluid
description: Add, tune, or troubleshoot procedural fluid surfaces such as water in a Stunner WebGPU scene using FluidSurface. Use for wave and wind settings, shoreline foam, reflections and refraction, GPU stage registration, and simulation performance.
---

# Add fluid surfaces in Stunner

1. Use `FluidSurface` and `createDefaultFluidMaterial` from `@dotdotdash/stunner-core`. Choose a finite tile size and calm-water height in scene units. Start with the default three cascades and a modest power-of-two `gridResolution` such as `128`. Use the [minimal shoreline example](references/shoreline-example.md) to establish a baseline with simple geometry.
2. Register `...fluid.stages` in `RendererEngineOptions.webGpuStages` before engine startup, keeping any other stages the scene needs. The `pre-scene` stage computes the waves and the `pre-post` stage shades the water from the scene color and depth. The renderer draws the water through those stages; `scene.meshes` should contain the banks, rocks, and other scene geometry.
3. Establish the waterline against real intersecting geometry before tuning foam. Use `setOptions` for height, amplitude, wind, cascades, or partial material changes. Adjust amplitude and `material.choppyScale` for wave shape, then `foamStrength` and `foamThickness` for the depth-edge band. Wind or cascade changes rebake the spectrum, so avoid resending them on every frame. Size and grid resolution are constructor options, and changing them requires a new `FluidSurface` and stage setup.
4. If the water is missing, check that both stages ran, look for WebGPU stage warnings, and verify the tile height, footprint, and camera. Refraction samples scene color available when the water stage runs; it cannot include draws that occur afterward. Water's procedural sky reflection has its own material controls, so verify the result before promising it will match a textured backdrop.
5. Dispose the fluid with the renderer. For a restart with a new GPU device, create a fresh surface and stage list. Compare performance at the intended scene size and device resolution. Lower the grid resolution first if the FFT and water mesh are too expensive, then check whether wave detail and the shoreline still hold up.

## References

- Read `fluid-simulation.md` in the installed core package's `documentation/` directory, or the [library guide](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/documentation/fluid-simulation.md), for wave stages, material controls, and compute cost.
- The [Hills demo](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/hills/index.ts) shows water against heightmapped terrain, live parameter updates, and cleanup. Choose your grid resolution using the target device's budget; that showcase uses a much denser grid.
