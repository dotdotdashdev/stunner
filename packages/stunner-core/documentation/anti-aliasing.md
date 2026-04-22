# Anti-Aliasing

Agent target: understand global anti-aliasing controls, backend behavior, and where each AA stage executes.

## Source of truth

- `packages/stunner-core/src/renderer/config/RendererConfig.ts`
- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
- `packages/stunner-core/src/renderer/webgl2/passes/AntiAliasingPass.ts`
- `packages/stunner-core/src/renderer/webgl2/shaders/fxaa.frag.glsl.ts`
- `packages/stunner-core/src/renderer/webgl2/shaders/smaa.frag.glsl.ts`
- `packages/stunner-core/src/renderer/webgl2/WebGl2DeferredPipeline.ts`
- `packages/stunner-react/src/hud/RendererHud.tsx`

## Config surface

Anti-aliasing now lives at the top level:

- `RendererConfig.antiAliasing.mode`: `'none' | 'fxaa' | 'smaa'`
- `RendererConfig.antiAliasing.webgpuMsaaSamples`: `1` (legacy field; WebGPU
  scene-pass MSAA is permanently `1x`. The 4x option was removed because the
  multisampled depth target it requires prevents later passes — notably the
  water render pass — from sampling `scene-depth`. The field is preserved so
  existing settings JSON keeps loading; non-`1` values are clamped at
  runtime.)

Default preset behavior:

- `mode: 'fxaa'`
- `webgpuMsaaSamples: 1`

## Supported modes

- `'none'`
- `'fxaa'`
- `'smaa'`

## Where anti-aliasing runs (backend behavior)

### WebGL2 deferred fallback

- Anti-aliasing is part of the WebGL2 deferred fallback path.
- The pass runs after `CompositePass` and before final backbuffer presentation.
- It operates on the current post-stack texture and writes to an internal AA target texture.

Pipeline integration details:

- Entry condition: `config.antiAliasing.mode !== 'none'`.
- Runtime timing label is `webgl2-fxaa` for FXAA and `webgl2-smaa` for SMAA.

### WebGPU production path

- Scene pass runs at sample count 1 (single-sample). The MSAA scene targets
  used by the historical `4x` path have been removed.
- Composite/color grading now writes to an intermediate texture.
- Final present step applies one of:
	- passthrough present (`mode: 'none'`)
	- FXAA (`mode: 'fxaa'`)
	- SMAA-style single-pass filter (`mode: 'smaa'`)
- Runtime timing labels are:
	- `webgpu-present` (no post AA)
	- `webgpu-fxaa`
	- `webgpu-smaa`

## Pass architecture

`AntiAliasingPass` owns two shader programs and one output target:

- Program A: fullscreen vertex + FXAA fragment shader.
- Program B: fullscreen vertex + SMAA fragment shader.
- Shared uniforms: `uSource`, `uInvResolution`.

At render time, the pass selects the program from mode:

- `'fxaa'` -> FXAA shader
- `'smaa'` -> SMAA shader

Both implementations are single-pass fullscreen filters with no temporal history.

## SMAA implementation specifics

Stunner's current SMAA mode is a single-pass, SMAA-style morphological edge blend:

- Luminance-based local edge detection in horizontal and vertical directions.
- Local contrast adaptive thresholding (`max(0.03, lumaCenter * 0.08)`).
- Dominant edge direction selection.
- Neighbor tap gathering at 1 px and 2 px offsets along dominant direction.
- Edge-strength-weighted blend back toward the original color.

Important scope note:

- This is not the full canonical SMAA 1x three-stage pipeline (edge detection, blend weights with area/search textures, neighborhood blending).
- It is an internal single-pass approximation designed for the WebGL2 fallback stack.

WebGPU uses the same single-pass SMAA-style approximation philosophy.

## HUD integration

`RendererHud` exposes anti-aliasing as a dedicated top-level disclosure:

- `Anti-Aliasing > Mode` controls global mode (`none` / `fxaa` / `smaa`).

The `WebGPU MSAA Samples` selector was removed when the scene MSAA path was
fixed at `1x`; post-AA mode (FXAA / SMAA) is the only AA control surfaced in
the HUD now.

Backend behavior in HUD:

- Mode selector is available for both backends.

## Render target and precision behavior

The AA output texture is recreated on resize and tracks the internal render resolution:

- Uses `RGBA16F` + `HALF_FLOAT` when `EXT_color_buffer_float` is available.
- Falls back to `RGBA8` + `UNSIGNED_BYTE` otherwise.
- Uses linear filtering and clamp-to-edge addressing.

## Practical mode guidance

- Use `'none'` for max throughput or if post filtering is undesirable.
- Use `'fxaa'` for the lowest-cost smoothing.
- Use `'smaa'` for stronger edge cleanup at higher shader cost than FXAA.
- WebGPU scene MSAA is fixed at `1x`; rely on post-AA (FXAA/SMAA) for edge
  smoothing on the WebGPU path.

## Agent guidance

- Document SMAA as implemented behavior, not as full reference SMAA 1x.
- When changing thresholds, taps, or blend weighting in `smaa.frag.glsl.ts`, update this document.
- When changing WebGPU AA pass order, update this document and `webgpu-production-frame-pipeline.md`.
- If a future full multi-pass SMAA implementation is introduced, split docs into "current fallback" and "reference/full" behavior sections.
