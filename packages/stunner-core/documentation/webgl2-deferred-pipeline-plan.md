# WebGL2 Deferred Rendering Pipeline — Implementation Plan

## Status: PHASES 0-9 COMPLETE

## Changelog

| Date | Phase | Summary |
|------|-------|---------|
| 2026-04-07 | Phase 9 | Added `RendererEngineOptions.webGl2Stages` and WebGL2 `pre-composite` injection execution with per-stage timing metrics and documented integration contract. |
| 2026-04-07 | Phase 8 | Added HUD and settings payload support for `webgl2.renderScale` and `webgl2.antiAliasing`, including import/export and runtime application in renderer config. |
| 2026-04-07 | Phase 7 | Added WebGL2 internal render-scale flow (`webgl2.renderScale`) so deferred/post passes run at scaled resolution and present to full canvas. |
| 2026-04-07 | Phase 6 | Added `AntiAliasingPass` with FXAA (`webgl2.antiAliasing = 'fxaa'`) integrated after composite. |
| 2026-04-07 | Phase 5 | Added `CompositePass` for fog, environment sky, key light source disk, and color grading/tonemapping in WebGL2 post chain. |
| 2026-04-07 | Phase 4f | Added `MotionBlurPass` for WebGL2 with camera-delta directional blur and depth-weighted sampling; integrated into deferred presentation pipeline after depth of field when enabled. |
| 2026-04-07 | Phase 4e | Added `DepthOfFieldPass` for WebGL2 with CoC prefilter, separable CoC-aware blur, and compositing; integrated into deferred presentation pipeline after emissive effects when enabled. |
| 2026-04-07 | Phase 4a | Fixed SSAO occlusion sign/weighting so AO darkens only against closer depth samples, preventing near-black final output in scenes like Sponza. |
| 2026-04-07 | Phase 4 | Corrected WebGL2 `deferred-lighting` debug view routing to show raw lighting target (pre post-stack), with `off` retaining post-processed output chain. |
| 2026-04-07 | Phase 4c | Refined emissive effects: added temporal accumulation history buffer for visible trails and switched light shafts from fixed UV anchoring to projected key-light screen UV derived from camera/view-projection. |
| 2026-04-07 | Phase 4c | Added `EmissiveEffectsPass` for WebGL2 with emissive extract/blur/compose stages and optional light shafts pass; integrated into deferred presentation pipeline after bloom when enabled. |
| 2026-04-07 | Phase 4b | Added `BloomPass` for WebGL2 with threshold/knee prefilter, iterative separable blur, and composition; integrated into deferred presentation pipeline after AO when enabled. |
| 2026-04-07 | Phase 4a | Added `AmbientOcclusionPass` for WebGL2 with SSAO evaluate + blur + composition stages, gated by `ambientOcclusion.enabled`, and integrated AO-composited output into deferred presentation for `off`/`deferred-lighting` views. |
| 2026-04-07 | Phase 3 | Improved clustered light assignment quality by adding frustum-aware XY tile bounds for local lights (point/spot) driven by camera FOV/aspect inputs, reducing per-cluster over-assignment. |
| 2026-04-07 | Phase 3 | Replaced fixed spot/point uniform loops with clustered texture-driven lighting data: CPU cluster assignment uploads per-cluster offsets/counts and light index lists, and shader reads texture-backed light/shadow metadata. |
| 2026-04-07 | Phase 3 | Added spot and point light deferred shading with atlas shadow sampling by exporting per-slot matrices/UV rects from `ShadowAtlasPass` and consuming them in `LightingPass`. |
| 2026-04-07 | Phase 3 | Added directional cascade selection in deferred lighting and shadow filter integration (`hard`, `pcf-3x3`, `pcf-5x5`) through PCF sampling. |
| 2026-04-07 | Phase 3 | Integrated primary directional shadow map sampling into `LightingPass` using world-position G-buffer data and shadow matrix from `ShadowAtlasPass`.
| 2026-04-07 | Phase 3 | Added initial `LightingPass` fullscreen deferred shading from G-buffer attachments and wired `deferred-lighting` debug view to the lighting target output. |
| 2026-04-07 | Phase 2 | Implemented `ShadowAtlasPass` with directional cascade depth rendering and spot/point depth atlas slot rendering using existing shadow planning/config modules; integrated into `WebGl2DeferredPipeline` timings as `webgl2-shadows`. |
| 2026-04-07 | Phase 1 | Implemented `GBufferPass` with WebGL2 MRT + depth attachments, scene mesh rendering (including cpuPacked instanced path), and debug presentation that samples real G-buffer/depth outputs for WebGL2 debug views. |
| 2026-04-07 | Phase 0 | Added backend-specific debug view sets in runtime controls and HUD selection (`WebGPU` vs `WebGL2`), with WebGL2 Phase 0 debug fallback visualization and documentation updates. |
| 2026-04-07 | Phase 0 | Added `renderer/webgl2/` scaffolding (`WebGl2DeferredPipeline`, `WebGl2ResourceManager`, `WebGl2ShaderLib`) and wired `RendererEngine` to prefer deferred WebGL2 with preview fallback. Added initial WebGL2 capability docs and HUD backend capability warnings. |
| — | — | Initial plan created |

---

## 1. Executive Summary

Replace the current `WebGl2PreviewRenderer` (a single-pass forward Blinn-Phong renderer) with a production-grade **deferred shading pipeline** that delivers high visual parity with the WebGPU path using only WebGL2 capabilities. The new renderer is a **completely separate, self-contained pipeline** — it does not attempt to mirror WebGPU abstractions, share GPU shader code, or depend on compute shaders in any way. It reads the same `RendererConfig` and `RenderScene` inputs and produces visual output to the same canvas.

---

## 2. Guiding Principles

1. **Zero regression to the WebGPU path.** All new code lives under a new directory (`renderer/webgl2/`). The existing `WebGl2PreviewRenderer` is left in place until the new pipeline is proven stable and is then deprecated.
2. **Incremental delivery.** Each phase produces a testable, shippable state. The agent should commit, verify stability, and update the changelog before advancing.
3. **Shared CPU-side logic only.** The WebGL2 pipeline may reuse the existing pure-TypeScript modules (`LightBuffers`, `ClusterGrid`, `ClusterAssignment`, `ShadowConfiguration`, `DirectionalShadowCascades`, `SpotPointShadowMapping`, `ShadowFiltering`, `Fog`, `ColorGrading`, `Bloom`, `AmbientOcclusion`, `DepthOfField`, `MotionBlur`, `Camera`, `MaterialTypes`, `MeshTypes`, `SceneTypes`). These are backend-agnostic.
4. **Own all GPU resources.** The WebGL2 pipeline owns its own GL programs, framebuffers, textures, and VAOs. It does not share a `GPUDevice` or WebGPU bind groups.
5. **Config-driven feature gating.** Every post-processing pass checks `RendererConfig` toggles, exactly like the WebGPU path. Disabled features produce zero draw calls.

---

## 3. Architecture Overview

```
RendererEngine
  │
  ├── WebGPU path (unchanged)
  │     └── WebGpuPostGraph
  │
  └── WebGL2 path (new)
        └── WebGl2DeferredPipeline       ← new top-level orchestrator
              ├── GBufferPass             ← geometry → G-buffer MRT
              ├── ShadowAtlasPass         ← shadow map rendering
              ├── LightingPass            ← fullscreen deferred shading
              ├── PostStack               ← ordered fullscreen post effects
              │     ├── AmbientOcclusionPass
              │     ├── BloomPass
              │     ├── EmissiveEffectsPass
              │     ├── DepthOfFieldPass
              │     ├── MotionBlurPass
              │     └── LightShaftsPass
              ├── CompositePass           ← fog, environment, color grading, AA, upscale
              └── WebGl2ResourceManager   ← FBO/texture/buffer lifecycle
```

### G-Buffer Layout (MRT with `WEBGL_draw_buffers` / WebGL2 native MRT)

| Attachment | Format | Content |
|---|---|---|
| `COLOR_ATTACHMENT0` | `RGBA16F` | Albedo RGB + Metallic |
| `COLOR_ATTACHMENT1` | `RGBA16F` | World Normal XYZ + Roughness |
| `COLOR_ATTACHMENT2` | `RGBA16F` | Emissive RGB + AO (from ORM) |
| `COLOR_ATTACHMENT3` | `RGBA8` | Material flags (transparency, shadow receive, etc.) |
| `DEPTH_ATTACHMENT` | `DEPTH_COMPONENT24` | Scene depth |

WebGL2 guarantees 4 draw buffers and `EXT_color_buffer_float` enables RGBA16F render targets.

---

## 4. Phased Implementation

### Phase 0 — Scaffolding & Wiring (Foundation)

**Goal:** New directory, empty pipeline class, wired into `RendererEngine` so that selecting WebGL2 instantiates the new pipeline (behind a feature flag initially) and clears the screen.

**Files to create:**
- `renderer/webgl2/WebGl2DeferredPipeline.ts` — class with `constructor(gl, camera)`, `render(scene, config): RenderPassTimingResult[]`, `resize(w, h)`, `dispose()`.
- `renderer/webgl2/WebGl2ResourceManager.ts` — FBO/texture/program cache utilities.
- `renderer/webgl2/WebGl2ShaderLib.ts` — `compileShader`, `linkProgram`, `getUniformLocations` helpers (refactored from `WebGl2PreviewRenderer`).

**Files to modify:**
- `renderer/RendererEngine.ts` — In `start()`, when backend is `webgl2`, instantiate `WebGl2DeferredPipeline` instead of `WebGl2PreviewRenderer`. Keep `WebGl2PreviewRenderer` available as a fallback during transition.
- In `drawFrame()`, call `this.webGl2DeferredPipeline.render(this.scene, this.config)` when the deferred pipeline is active.

**Acceptance criteria:**
- WebGL2 mode clears to the environment sky color from config.
- `RenderPassTimingResult[]` is returned with a `webgl2-clear` entry.
- WebGPU path is completely unaffected.
- No new imports added to WebGPU-path files.

---

### Phase 1 — G-Buffer Pass (Geometry)

**Goal:** Render all scene meshes into a G-buffer framebuffer using MRT.

**Files to create:**
- `renderer/webgl2/passes/GBufferPass.ts`
- `renderer/webgl2/shaders/gbuffer.vert.glsl.ts` (inline GLSL string)
- `renderer/webgl2/shaders/gbuffer.frag.glsl.ts` (inline GLSL string)

**Implementation details:**

1. **Vertex shader:** Transform position, normal, tangent, UV. Output world position, TBN matrix, UV. Accept a model matrix uniform and a view-projection uniform.

2. **Fragment shader:** MRT output to 4 targets. Sample all material texture slots (baseColor, normal, ORM, RM, roughness, metallic, emissive). Respect `PbrMaterial` fields identically to the existing preview renderer's material handling, but output to deferred buffers instead of performing lighting.

3. **Geometry caching:** Use a `WeakMap<MeshGeometry, CachedVAO>` pattern (VAOs instead of raw buffer binds). Track `geometry.version` for dynamic meshes.

4. **Texture caching:** Reuse the `Image`-based async texture loader pattern from `WebGl2PreviewRenderer`, but refactor it into `WebGl2ResourceManager` for shared use.

5. **Draw order:**
   - Opaque meshes first (depth write ON, blend OFF).
   - Transparent meshes after (depth write OFF, blend ON for albedo target only; normal/material targets written unblended per WebGPU convention).

6. **Instanced meshes:**
   - For `cpuPacked` instanced meshes: use `gl.drawElementsInstanced()` with per-instance attribute buffers for the model matrix (4 × vec4) and material index.
   - Skip `gpuExternal` draw sources (these require compute, which is WebGPU-only).

7. **Skinned meshes:**
   - Consume `MeshGeometry.skinning` (jointIndices, jointWeights).
   - CPU-skinned vertices are already baked into `geometry.vertices` by `AnimatedGltfLoader` each frame — the G-buffer pass simply needs to honor `geometry.version` to re-upload.

8. **Frustum culling:**
   - If `config.visibility.frustumCullingEnabled`, perform CPU-side frustum-sphere test against mesh bounds before issuing draw calls. Use the existing `Camera` view-projection matrix and `frustumCullingPadding`.

**Acceptance criteria:**
- G-buffer FBO is created at correct resolution with all 4 color attachments + depth.
- Opaque and transparent meshes render correctly.
- Instanced meshes render with correct per-instance transforms and materials.
- Rendering a scene and reading back G-buffer textures shows correct albedo, normals, depth.

---

### Phase 2 — Shadow Rendering

**Goal:** Render shadow maps and approximate shadows for all light types.

**Files to create:**
- `renderer/webgl2/passes/ShadowAtlasPass.ts`
- `renderer/webgl2/shaders/shadow.vert.glsl.ts`
- `renderer/webgl2/shaders/shadow.frag.glsl.ts`

**Implementation details:**

1. **Shadow atlas:** Allocate a single depth-only FBO with a `DEPTH_COMPONENT24` texture at `config.shadows.atlasSize` resolution. Use `buildSpotPointShadowAtlasPlan()` from the existing CPU module to plan slot layout.

2. **Directional shadows:** Use `buildDirectionalCascades()` to compute cascade splits. Render each cascade into a separate region of a directional shadow map texture at `config.shadows.directionalResolution`. Use `resolveShadowSettings()` for per-type technique selection.

3. **Per-type technique:**
   - `shadow-map`: Render depth from light's perspective using a simple depth-only shader. Each shadow-casting mesh is drawn with `gl.viewport` set to the atlas slot region.
   - `approximate`: Use the existing `ShadowFiltering` CPU-side logic to compute analytic sphere-based shadow terms. Pass shadow caster data as a uniform buffer or texture.

4. **Filtering:** Apply PCF in the lighting pass (Phase 3) by sampling the shadow map with offsets corresponding to `config.shadows.filter` (`hard`, `pcf-3x3`, `pcf-5x5`).

5. **Shadow map biases:** Respect `shadowMapBias`, `shadowMapSoftness`, `shadowMapStrength` and per-light-type tuning values.

**Acceptance criteria:**
- Directional cascade shadow maps are generated correctly.
- Point/spot shadow atlas is populated.
- Shadow maps are readable as textures for the lighting pass.
- Technique selection works (approximate vs shadow-map per light type).

---

### Phase 3 — Deferred Lighting Pass

**Goal:** Fullscreen pass that reads G-buffer + shadow maps and computes final lit color.

**Files to create:**
- `renderer/webgl2/passes/LightingPass.ts`
- `renderer/webgl2/shaders/deferred-lighting.frag.glsl.ts`
- `renderer/webgl2/shaders/fullscreen-quad.vert.glsl.ts` (shared by all fullscreen passes)

**Implementation details:**

1. **Fullscreen quad:** Render a screen-filling triangle (3 vertices, no index buffer). Shared vertex shader outputs UV and clip position.

2. **Light data upload:** Pack light data using `packLights()` from `LightBuffers.ts`. Upload as a uniform buffer (UBO) or, if exceeding WebGL2 UBO limits, as a data texture.

3. **Clustered lighting (simplified):**
   - Use `buildClusterGrid()` and `assignLightsToClusters()` on CPU each frame.
   - Pack cluster assignment data (counts, offsets, light indices) into a `TEXTURE_2D` (data texture) or `UNIFORM_BUFFER`.
   - The deferred lighting fragment shader reads cluster data to determine which lights affect each pixel, using screen-space position and linear depth to compute the cluster index.
   - This avoids compute shaders entirely — the CPU does the cluster assignment and the result is uploaded as texture data.

4. **PBR shading:**
   - Cook-Torrance BRDF with GGX normal distribution, Smith geometry, Schlick Fresnel.
   - Read albedo, normal, roughness, metallic, emissive, AO from G-buffer.
   - Accumulate light contributions from clustered point/spot/area lights.
   - Apply directional light with shadow.
   - Apply fill light and ambient terms from `config.globalIllumination`.

5. **Shadow evaluation in shader:**
   - Sample shadow atlas/cascade textures.
   - Apply PCF kernel based on `config.shadows.filter`.
   - Apply per-light-type strength/softness values.
   - For approximate shadows, evaluate analytic occlusion from shadow caster sphere data.

6. **Output:** Write to an HDR color FBO (`RGBA16F`). This is the input to the post-processing stack.

**Acceptance criteria:**
- Scene is fully lit with all light types.
- Shadows are visible and match technique selection.
- Clustered lighting correctly limits per-pixel light evaluation.
- Fill light, ambient, environment specular terms are applied.

---

### Phase 4 — Post-Processing Stack

**Goal:** Implement all post effects as individual fullscreen passes reading/writing FBOs, in the same order as the WebGPU path.

Each pass follows the same pattern:
1. Check config toggle (e.g., `config.bloom.enabled`). Skip if disabled.
2. Bind input FBO textures as samplers.
3. Render fullscreen quad with effect-specific shader.
4. Output to a new FBO or ping-pong the HDR buffer.

#### Phase 4a — Ambient Occlusion (SSAO)

**Files:**
- `renderer/webgl2/passes/AmbientOcclusionGlPass.ts`
- `renderer/webgl2/shaders/ssao.frag.glsl.ts`
- `renderer/webgl2/shaders/ssao-blur.frag.glsl.ts`

**Approach:** Screen-space AO using depth + normal G-buffer. Sample hemisphere kernel (size from `config.ambientOcclusion.sampleCount`). Blur pass to reduce noise. Respect `quality`, `radius`, `intensity`.

#### Phase 4b — Bloom

**Files:**
- `renderer/webgl2/passes/BloomGlPass.ts`
- `renderer/webgl2/shaders/bloom-prefilter.frag.glsl.ts`
- `renderer/webgl2/shaders/bloom-blur.frag.glsl.ts`

**Approach:** Bright-pass prefilter (threshold + knee from config). Mip-chain downscale/upscale with separable Gaussian blur. `config.bloom.mipCount` levels. Additive blend at `config.bloom.intensity`.

#### Phase 4c — Emissive Effects & Light Shafts

**Files:**
- `renderer/webgl2/passes/EmissiveEffectsGlPass.ts`
- `renderer/webgl2/shaders/emissive-accum.frag.glsl.ts`
- `renderer/webgl2/shaders/light-shafts.frag.glsl.ts`

**Approach:** Emissive accumulation via ping-pong FBO history (trailLength, blur, boost). Light shafts via radial blur from key light screen position (intensity, decay, sampleCount, threshold).

#### Phase 4d — Transparent Refraction Fallback Integration (No SSR)

**Files:**
- `renderer/webgl2/passes/CompositeGlPass.ts` (or equivalent transparent/composite stage)
- `renderer/webgl2/shaders/composite.frag.glsl.ts` (or equivalent)

**Approach:** Keep WebGL2 as a non-SSR pipeline. For transparent/glass materials, integrate alpha + Fresnel refraction fallback behavior and document tuning guidance. Do not introduce SSR passes for WebGL2 parity.

#### Phase 4e — Depth of Field

**Files:**
- `renderer/webgl2/passes/DepthOfFieldPass.ts`
- `renderer/webgl2/shaders/dof-prefilter.frag.glsl.ts`
- `renderer/webgl2/shaders/dof-blur.frag.glsl.ts`
- `renderer/webgl2/shaders/dof-compose.frag.glsl.ts`

**Approach:** Compute CoC from depth using `config.depthOfField` fields, run separable CoC-aware blur, then composite blurred and source color using CoC mask.

#### Phase 4f — Motion Blur

**Files:**
- `renderer/webgl2/passes/MotionBlurPass.ts`
- `renderer/webgl2/shaders/motion-blur.frag.glsl.ts`

**Approach:** Camera-based motion blur using per-frame camera delta (same `deltaPosition`/`deltaForward` calculation as `WebGpuPostGraph`). Directional blur along velocity vector. Respect `intensity`, `shutterAngle`, `sampleCount`.

**Acceptance criteria for Phase 4 (all sub-phases):**
- Each post effect is visually comparable to the WebGPU equivalent.
- Toggling each effect on/off in RendererConfig works correctly.
- Performance is acceptable (each pass adds < 2ms at 1080p on mid-range hardware).

---

### Phase 5 — Composite, Fog, Environment, Color Grading

**Files to create:**
- `renderer/webgl2/passes/CompositePass.ts`
- `renderer/webgl2/shaders/composite.frag.glsl.ts`

**Implementation details:**

1. **Fog:** Apply distance + height fog using `config.fog` parameters. Uses the same math as `evaluateFog()`.

2. **Environment/sky:** Render sky when depth is at far plane. Apply horizon blend, ground lift, sky color above/below, horizon fog color from `config.environment`.

3. **Key light source disk:** Render sun disk when `globalIllumination.keyLightSourceVisible`.

4. **Color grading:** Apply exposure → saturation → contrast → temperature/tint → tonemapper. Same algorithm as `applyColorGrading()` but in GLSL.

5. **Debug views:** Support backend-appropriate `config.clustered.debugView` modes by overriding composite output (WebGPU set and WebGL2 deferred-buffer set).

6. **Output:** Write to the canvas backbuffer (or the resolution-scaled intermediate target — see Phase 7).

**Acceptance criteria:**
- Full scene with fog, sky, sun disk, and color grading matches WebGPU output style.
- Debug views work.

---

### Phase 6 — Anti-Aliasing Pass

**Files to create:**
- `renderer/webgl2/passes/AntiAliasingPass.ts`
- `renderer/webgl2/shaders/fxaa.frag.glsl.ts`

**Implementation details:**

1. **FXAA 3.11** as the default AA technique. This is a single fullscreen pass reading the composited color.
2. **Configurable:** Add a new optional field to `RendererConfig` (or a WebGL2-specific sub-config — see Phase 8):
   - `webgl2.antiAliasing: 'none' | 'fxaa'` (default: `'fxaa'`).
3. Run after composite, before final output.

**Acceptance criteria:**
- Edge aliasing is visibly reduced.
- AA can be disabled.

---

### Phase 7 — Resolution Scaling

**Files to modify:**
- `renderer/webgl2/WebGl2DeferredPipeline.ts`
- `renderer/webgl2/WebGl2ResourceManager.ts`

**Implementation details:**

1. Add a `webgl2.renderScale` field to config (default `1.0`, range `0.25` to `1.0`).
2. All G-buffer, shadow, lighting, and post-processing FBOs are allocated at `floor(canvasWidth * renderScale) × floor(canvasHeight * renderScale)`.
3. The final composite/AA pass outputs to a full-resolution FBO.
4. A final upscale blit (`gl.blitFramebuffer` or a fullscreen shader with bilinear sampling) writes from the reduced-resolution result to the canvas at full resolution.

**Acceptance criteria:**
- Setting `renderScale: 0.5` cuts pixel count by 4× and improves frame time.
- Visual quality degrades gracefully.
- Setting `renderScale: 1.0` produces identical output to no scaling.

---

### Phase 8 — RendererConfig Extension & HUD Integration

**Files to modify:**
- `renderer/config/RendererConfig.ts` — Add optional `webgl2?: WebGl2Config` section:
  ```typescript
  export type WebGl2Config = {
    renderScale: number;          // 0.25 – 1.0, default 1.0
    antiAliasing: 'none' | 'fxaa'; // default 'fxaa'
    maxTextureUnits: number;      // auto-detected, exposed for diagnostics
    deferredMrtEnabled: boolean;  // auto-detected, can force-disable
  };
  ```
- `RendererHud.tsx` — Add a **WebGL2 Settings** disclosure section (only visible when `renderBackend === 'webgl2'`):
  - Render scale slider (`0.25` – `1.0`, step `0.05`)
  - Anti-aliasing toggle (none / FXAA)
- `SettingsIO.ts` — Add `webgl2` to panel settings shape for import/export support.

**Acceptance criteria:**
- WebGL2-specific controls appear in HUD only when running WebGL2.
- Changing render scale and AA mode takes effect immediately.
- Settings export/import includes WebGL2 fields.

---

### Phase 9 — Frame Hook / Pass Injection Parity

**Goal:** Support `beforeFrame` and `afterFrame` hooks, plus a limited injection point system for the WebGL2 path.

**Files to modify:**
- `renderer/RendererEngine.ts` — Frame hooks already fire for both backends. No change needed for hooks.
- `renderer/webgl2/WebGl2DeferredPipeline.ts` — Add injection points:
  - `pre-composite`: Fires after all post-processing, before composite. Provides the GL context, current color FBO, depth texture, and config. External code can bind its own shaders and draw.

**Contract:**
```typescript
export type WebGl2InjectionPoint = 'pre-composite';

export type WebGl2InjectionContext = {
  gl: WebGL2RenderingContext;
  config: Readonly<RendererConfig>;
  frameIndex: number;
  timeSeconds: number;
  deltaTimeMs: number;
  width: number;
  height: number;
  colorTexture: WebGLTexture;   // current HDR color
  depthTexture: WebGLTexture;   // scene depth
  normalTexture: WebGLTexture;  // G-buffer normals
};

export type WebGl2InjectionStage = {
  name: string;
  injectionPoint: WebGl2InjectionPoint;
  execute: (context: WebGl2InjectionContext) => void;
};
```

- Add `webGl2Stages?: WebGl2InjectionStage[]` to `RendererEngineOptions`.
- Pipeline executes stages at the declared injection point, in array order.

**Acceptance criteria:**
- `beforeFrame`/`afterFrame` hooks work identically on WebGL2.
- A `pre-composite` injection stage can draw additional post effects.

---

### Phase 10 — Batching & Instanced Draw Optimization

**Goal:** Optimize draw call count for scenes with many meshes sharing geometry/materials.

**Files to modify:**
- `renderer/webgl2/passes/GBufferPass.ts`
- `renderer/webgl2/passes/ShadowAtlasPass.ts`

**Implementation details:**

1. **Material batching:** Sort opaque meshes by (geometry, material) tuple. Draw meshes with identical geometry using `gl.drawElementsInstanced()` with instance buffer containing per-instance model matrix + material index.

2. **Instanced mesh path:** Already handled in Phase 1 for `SceneInstancedMesh`. Phase 10 extends this with:
   - Material table upload as a UBO or data texture (matching the WebGPU path's `instancedMaterialTableBuffer` concept).
   - Per-instance `custom0`/`custom1` attributes forwarded as instance vertex attributes.

3. **Shadow batching:** Group shadow-casting meshes by geometry, render with instancing where possible.

**Acceptance criteria:**
- Draw call count is reduced by ≥50% for scenes with repeated geometry.
- Visual output is identical.
- No regression in single-mesh scenes.

---

### Phase 11 — Deprecate Preview Renderer & Cleanup

**Files to modify:**
- `renderer/RendererEngine.ts` — Remove `WebGl2PreviewRenderer` instantiation. Remove `cpuPostGraph` for WebGL2 path. The deferred pipeline is now the sole WebGL2 renderer.
- `renderer/webgl/WebGl2PreviewRenderer.ts` — Add deprecation notice. Optionally delete after one release cycle.
- `renderer/post/PostProcessingGraph.ts` — Mark as WebGL2-legacy or remove if unused.

**Acceptance criteria:**
- WebGL2 path uses only the deferred pipeline.
- No dead code remains in the main rendering path.
- WebGPU path is completely unaffected.

---

### Phase 12 — Documentation

**Files to create:**
- `documentation/webgl2-deferred-pipeline.md` — Full description of the WebGL2 pipeline architecture, G-buffer layout, pass ordering, config fields, and differences from WebGPU path.
- `documentation/webgl2-injection-api.md` — Injection point documentation for external integrators.

**Files to modify:**
- `documentation/context.md` — Add WebGL2 pipeline entries to the read-by-task index.
- `documentation/backend-selection-and-notifications.md` — Update to note that WebGL2 now runs a deferred shading pipeline.
- `documentation/renderer-configuration.md` — Document `webgl2` config section.

---

## 5. Agent Operating Instructions

### Per-step workflow

1. **Read context.md** and this plan before starting any step.
2. **Read all files listed in the step** before making changes.
3. **Make changes.** Prefer small, atomic commits. Each commit should compile and not break existing tests.
4. **Verify stability:**
   - Run `npm run build` (or equivalent) in `stunner-core`.
   - If a demo exists, verify WebGPU path still works.
   - Verify WebGL2 path produces expected output for the current phase.
5. **Update the changelog** at the top of this file with date, phase, and summary.
6. **Do not modify files outside the current phase's scope** unless fixing a bug discovered during the phase.

### Key constraints

- **Never modify `WebGpuPostGraph.ts`** or any WebGPU shader code.
- **Never add WebGL2 imports to WebGPU-path files.**
- **Reuse CPU-side modules freely** (`LightBuffers`, `ClusterGrid`, `ClusterAssignment`, `ShadowConfiguration`, `DirectionalShadowCascades`, `SpotPointShadowMapping`, `ShadowFiltering`, `Camera`, `Fog`, `ColorGrading`, `Bloom`, `AmbientOcclusion`, `DepthOfField`, `MotionBlur`).
- **All GLSL shaders** are `#version 300 es` strings embedded in `.ts` files. No external `.glsl` file loading.
- **All new types** must be exported from their module files. Public API types should be re-exported from `index.ts` if they are part of the external contract.
- **Error handling:** All GL resource allocations must be null-checked. Pipeline must fail gracefully (log warning, fall back to clear-color) if G-buffer creation fails (e.g., `EXT_color_buffer_float` not available).
- **WebGL2 extension detection:** On init, check for `EXT_color_buffer_float` (required for RGBA16F render targets). If unavailable, log a clear error and fall back to RGBA8 G-buffer with reduced quality.

### File naming convention

```
renderer/webgl2/
  WebGl2DeferredPipeline.ts          # Top-level orchestrator
  WebGl2ResourceManager.ts           # FBO/texture/buffer lifecycle
  WebGl2ShaderLib.ts                 # Compile/link/uniform helpers
  passes/
    GBufferPass.ts
    ShadowAtlasPass.ts
    LightingPass.ts
    AmbientOcclusionGlPass.ts
    BloomGlPass.ts
    EmissiveEffectsGlPass.ts
    DepthOfFieldGlPass.ts
    MotionBlurGlPass.ts
    LightShaftsGlPass.ts
    CompositeGlPass.ts
    AntiAliasingGlPass.ts
  shaders/
    fullscreen-quad.vert.glsl.ts
    gbuffer.vert.glsl.ts
    gbuffer.frag.glsl.ts
    gbuffer-instanced.vert.glsl.ts
    shadow.vert.glsl.ts
    shadow.frag.glsl.ts
    deferred-lighting.frag.glsl.ts
    ssao.frag.glsl.ts
    ssao-blur.frag.glsl.ts
    bloom-prefilter.frag.glsl.ts
    bloom-blur.frag.glsl.ts
    emissive-accum.frag.glsl.ts
    light-shafts.frag.glsl.ts
    dof-prefilter.frag.glsl.ts
    dof-blur.frag.glsl.ts
    motion-blur.frag.glsl.ts
    composite.frag.glsl.ts
    fxaa.frag.glsl.ts
    upscale.frag.glsl.ts
```

---

## 6. Risk Register

| Risk | Mitigation |
|------|-----------|
| `EXT_color_buffer_float` not available on some mobile WebGL2 | Detect on init, fall back to RGBA8 G-buffer with lower-quality lighting |
| Clustered lighting data exceeds UBO size limits | Fall back to data-texture upload (RGBA32F texture) for cluster + light data |
| Too many texture units needed in lighting pass | WebGL2 guarantees 16 texture units minimum; budget carefully (G-buffer: 5, shadow atlas: 2, cluster data: 2, light data: 1, misc: 2 = 12 total) |
| Performance regression from CPU-side cluster assignment every frame | Profile. Cluster assignment is O(lights × Z-slices). For typical budgets (≤512 lights, ≤32 slices) this is sub-millisecond |
| FXAA quality insufficient | FXAA 3.11 is proven. Could add SMAA in a future phase if needed |
| Shadow map atlas overflow | `buildSpotPointShadowAtlasPlan` already reports overflow; skip overflowed lights with warning |

---

## 7. Stakeholder Decisions (Resolved)

1. **Post pass order:** Use the alternate order defined in this plan for WebGL2.
2. **Transparency/refraction scope:** WebGL2 path targets simple alpha + Fresnel refraction behavior. Do not pursue SSR refraction parity.
3. **Compute/gpuExternal support:** WebGL2 does not support compute-driven or `gpuExternal` rendering. CPU fallback logic is required for apps that need parity behavior.
4. **WebGL2 light budgets:** Start with lower budgets on WebGL2 and clamp at runtime.
5. **Injection flexibility:** WebGL2 injection points can be bespoke and should maximize flexibility while prioritizing stability; matching WebGPU injection API 1:1 is not required.
