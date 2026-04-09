# WebGL2 Deferred Pipeline

Agent target: understand the bespoke WebGL2 fallback pipeline and how it differs from the primary WebGPU path.

## Source of truth

- `packages/stunner-core/src/renderer/RendererEngine.ts`
- `packages/stunner-core/src/renderer/webgl2/WebGl2DeferredPipeline.ts`
- `packages/stunner-core/src/renderer/webgl2/WebGl2ResourceManager.ts`
- `packages/stunner-core/src/renderer/webgl/WebGl2PreviewRenderer.ts` (deprecated reference only)

## Current status

- Phase 0 is active.
- WebGL2 mode initializes `WebGl2DeferredPipeline` first.
- If deferred rendering fails, engine falls back to CPU clear path.
- Phase 1 foundation is active: a `GBufferPass` renders MRT attachments and depth, and debug presentation samples real G-buffer textures.
- Phase 2 foundation is active: a `ShadowAtlasPass` renders directional cascade depth maps and spot/point atlas depth slots.
- Phase 3 foundation is active: a `LightingPass` shades from G-buffer attachments into a dedicated lighting target.
- `deferred-lighting` debug view now presents the lighting target, while G-buffer debug views continue to present live attachment/depth outputs.
- Directional shadow consumption is now integrated for the primary directional map path (first-cascade sampling).
- Directional shadow consumption now supports cascade selection using camera distance and stacked cascade regions in the directional shadow map.
- Directional filtering now follows `config.shadows.filter` (`hard`, `pcf-3x3`, `pcf-5x5`) via shader-side PCF radius selection.
- Spot and point light contributions now sample the spot/point atlas depth map through per-slot metadata exported by `ShadowAtlasPass`.
- Lighting now consumes CPU-built clustered assignment data via WebGL2 data textures (cluster records + light index lists), with a shader safety cap per pixel (`MAX_CLUSTER_LIGHTS_PER_PIXEL = 128`) and runtime cap from `clustered.maxLightsPerCluster`.
- Spot/point light data and shadow metadata are texture-backed in `LightingPass` (instead of fixed-size uniform arrays), allowing larger backend-configured light budgets while preserving directional and atlas shadow paths.
- CPU clustered assignment now computes frustum-aware XY tile bounds for local lights using camera FOV/aspect, reducing over-assignment versus the previous all-tiles-per-slice behavior.
- Phase 4a foundation is active: `AmbientOcclusionPass` runs SSAO + blur + AO composition when `ambientOcclusion.enabled`, and `off` / `deferred-lighting` presentation now prefers the AO-composited lighting output.
- Phase 4b foundation is active: `BloomPass` runs bright prefilter + iterative separable blur + compose when `bloom.enabled`, sourcing AO-composited lighting when available and presenting bloom-composited output for `off` / `deferred-lighting`.
- Phase 4c foundation is active: `EmissiveEffectsPass` runs emissive extract + blur + compose when `emissiveEffects.enabled`, with optional light shafts enabled via `emissiveEffects.lightShafts.enabled` and integrated after bloom in deferred presentation.
- Phase 4e foundation is active: `DepthOfFieldPass` runs CoC prefilter + separable blur + composition when `depthOfField.enabled`, and is integrated after emissive effects in deferred presentation.
- Phase 4f foundation is active: `MotionBlurPass` runs camera-delta directional blur with depth weighting when `motionBlur.enabled`, and is integrated after depth of field in deferred presentation.
- Phase 5 foundation is active: `CompositePass` applies fog, environment sky, key light source disk, and color grading/tonemapping for final WebGL2 scene output.
- Phase 5b foundation is active: `ReflectionsPass` applies probe/planar metallic reflection approximation using scene descriptors (`reflectionProbes`, `planarReflections`) after composite.
- Phase 6 foundation is active: `AntiAliasingPass` applies final post AA when `webgl2.antiAliasing` is set to `fxaa` or `smaa`.
- Phase 7 foundation is active: deferred and post passes respect `webgl2.renderScale` for internal resolution, then present to full canvas.
- Phase 10 foundation is active: eligible CPU-packed instanced meshes use instanced draws in G-buffer and shadow passes to reduce draw calls.
- Phase 11 foundation is active: WebGL2 runtime uses deferred pipeline as the sole active path; legacy preview renderer is retained as deprecated reference only.
- Emissive trails now use a temporal accumulation history buffer (ping-pong) driven by `emissiveEffects.trailLength`, instead of single-frame blur-only composition.
- Light shafts now use projected key-light screen UV derived from camera view-projection and active directional light/config direction, replacing the fixed placeholder UV.
- SSAO depth relation was corrected to occlude only when neighbor samples are closer than the center sample; this prevents whole-scene darkening in large enclosed scenes (for example Sponza).
- `deferred-lighting` debug view now shows raw lighting target output (pre post-stack) while `off` continues to show the post-processed chain.
- Post-stack routing now chains an explicit per-frame current texture (Lighting -> AO -> Bloom -> Emissive), avoiding stale disabled-pass textures that could produce black output when enabling emissive effects.

## Design goals

- Approximate visual parity with WebGPU using deferred shading, not 1:1 pipeline parity.
- Keep WebGPU path isolated and unchanged.
- Reuse backend-agnostic CPU modules when possible.
- Keep feature toggles driven by `RendererConfig`.

## Backend differences that matter

- WebGL2 fallback does not support compute-driven `gpuExternal` draw sources.
- WebGL2 enforces lower light budgets for stability:
  - `webgl2.maxPointLights` (default `256`)
  - `webgl2.maxSpotLights` (default `128`)
  - `webgl2.maxAreaLights` (default `16`)
- WebGL2 deferred uses probe/planar reflections only; use `reflections.mode = 'probe'` for reflections and `reflections.mode = 'none'` to disable them.
- Transparent materials on WebGL2 should use simple alpha + Fresnel refraction behavior for glass-like fallback.

## WebGL2 debug views

The WebGL2 HUD exposes deferred-buffer-oriented debug views:

- `off`
- `gbuffer-albedo`
- `metallic-buffer`
- `roughness-buffer`
- `gbuffer-normals`
- `gbuffer-depth`
- `deferred-lighting`
- `ssao-buffer`
- `emissive-buffer`

Current behavior has moved beyond fallback clear colors: WebGL2 debug views now sample actual G-buffer attachments (albedo, normals, emissive) and depth visualization.
`metallic-buffer` visualizes the metallic channel stored in `gBufferAlbedoMetallic.a` as grayscale.
`roughness-buffer` visualizes the roughness channel stored in `gBufferNormalRoughness.a` as grayscale.

## Agent guidance

- For advanced feature requests, implement WebGPU-first functionality and a separate WebGL2 fallback path.
- Explicitly document visual and performance degradation on fallback paths.
- Do not assume WebGPU injection points and WebGL2 injection points are identical.

## Recent settings updates (post phase 12)

- Key light azimuth/elevation moved from `shadows` to `globalIllumination` so all `keyLight*` controls live together.
- Key light source profile now includes `globalIllumination.keyLightSourceEdgeSoftness` (`0` = hard disk, `1` = full center-to-edge gradient).
- WebGPU composite grading now honors `colorGrading.tonemapper` (`aces`, `filmic`, `reinhard`) instead of hard-coding ACES.
