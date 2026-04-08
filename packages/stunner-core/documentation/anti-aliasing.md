# Anti-Aliasing

Agent target: understand WebGL2 anti-aliasing options, where they run, and what Stunner's SMAA path currently implements.

## Source of truth

- `packages/stunner-core/src/renderer/config/RendererConfig.ts`
- `packages/stunner-core/src/renderer/webgl2/passes/AntiAliasingPass.ts`
- `packages/stunner-core/src/renderer/webgl2/shaders/fxaa.frag.glsl.ts`
- `packages/stunner-core/src/renderer/webgl2/shaders/smaa.frag.glsl.ts`
- `packages/stunner-core/src/renderer/webgl2/WebGl2DeferredPipeline.ts`

## Supported modes

`RendererConfig.webgl2.antiAliasing` supports:

- `'none'`
- `'fxaa'`
- `'smaa'`

Default preset behavior uses `'fxaa'`.

## Where anti-aliasing runs

- Anti-aliasing is part of the WebGL2 deferred fallback path.
- The pass runs after `CompositePass` and before final backbuffer presentation.
- It operates on the current post-stack texture and writes to an internal AA target texture.

Pipeline integration details:

- Entry condition: `config.webgl2.antiAliasing !== 'none'`.
- Runtime timing label is `webgl2-fxaa` for FXAA and `webgl2-smaa` for SMAA.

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

## Render target and precision behavior

The AA output texture is recreated on resize and tracks the internal render resolution:

- Uses `RGBA16F` + `HALF_FLOAT` when `EXT_color_buffer_float` is available.
- Falls back to `RGBA8` + `UNSIGNED_BYTE` otherwise.
- Uses linear filtering and clamp-to-edge addressing.

## Practical mode guidance

- Use `'none'` for max throughput or if post filtering is undesirable.
- Use `'fxaa'` for the lowest-cost smoothing.
- Use `'smaa'` for stronger edge cleanup at higher shader cost than FXAA in the fallback path.

## Agent guidance

- Document SMAA as implemented behavior, not as full reference SMAA 1x.
- When changing thresholds, taps, or blend weighting in `smaa.frag.glsl.ts`, update this document.
- If a future full multi-pass SMAA implementation is introduced, split docs into "current fallback" and "reference/full" behavior sections.
