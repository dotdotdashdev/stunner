---
name: stunner-cinematic
description: Shape a Stunner scene's cinematic look with PBR materials, lighting, shadows, sky, reflections, fog, depth of field, bloom, color grading, and anti-aliasing. Use when tuning the appearance of a scene that already renders.
---

# Tune a cinematic look in Stunner

1. Pick a representative camera view and get a baseline with the current scene and renderer settings. Preserve the project's existing preset and unrelated settings. For a new scene, start from `createRendererConfig(preset, overrides)`. For a running scene, update its existing config with `engine.updateConfig(...)` after merging the intended changes.
2. Establish exposure, material response, and light direction before adding effects. Use roughness and metallic to shape highlights, then adjust the key, fill, and shadows. Check shadow-caster flags and technique before raising atlas or map resolution. Preserve authored asset lights if they already define the look.
3. Choose which environment contribution you need. The procedural sky and `createSkySphere` affect what the viewer sees. `scene.environment` supplies image-based lighting, while `scene.environmentMap` provides a reflection fallback outside probe or planar coverage. Tune glass through material transmission and the existing screen-space refraction path. Transparent meshes are skipped by the shadow-map caster path.
4. Add effects in small steps. Establish tone mapping and exposure, set focus distance in scene units, then adjust fog for depth and bloom for bright or emissive detail. Inspect the lit scene and each relevant debug view before changing another block. Choose an `antiAliasing.mode` supported by the installed WebGPU path (`none`, `fxaa`, or `smaa` in `0.4.3`).
5. Compare before and after with the same camera and resolution. Check dark and bright parts of the scene, motion, and the intended device class. If the app uses HUD presets or separate desktop and mobile settings, round-trip the chosen settings through its existing import and export flow.

## Read the matching topic

Use `documentation/` in the installed `@dotdotdash/stunner-core` package, or `packages/stunner-core/documentation/` in a checkout. Verify version-sensitive fields against the installed types. The [library documentation](https://github.com/dotdotdashdev/stunner/tree/main/packages/stunner-core/documentation) can help locate topics.

| Task | Read |
| --- | --- |
| Shape lights and shadows | `mesh-and-light-factories.md`, `shadow-configuration.md`, `shadow-filtering-overrides.md` |
| Choose sky, lighting, reflections, or glass | `sky-and-environment.md`, `material-transparency-refraction.md` |
| Tune a specific effect | The matching topical doc: `bloom.md`, `fog.md`, `depth-of-field.md`, `ambient-occlusion.md`, `emissive-effects.md`, `color-grading-tone-mapping.md`, or `anti-aliasing.md` |
| Check which stage consumes the setting | `webgpu-production-frame-pipeline.md` for the live pipeline, `runtime-controls-and-debug-views.md` for inspecting its outputs |
