# WebGL2 Injection API

Agent target: integrate bespoke WebGL2 fallback effects through explicit injection stages.

## Source of truth

- `packages/stunner-core/src/renderer/webgl2/WebGl2DeferredPipeline.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts`

## Injection stage registration

Register stages via `RendererEngineOptions.webGl2Stages`.

Supported injection points:

- `pre-composite`

This runs after deferred lighting and post stack effects (AO, bloom, emissive, DoF, motion blur) and before composite/final grading.

## Types

```ts
export type WebGl2InjectionPoint = 'pre-composite';

export type WebGl2InjectionContext = {
  gl: WebGL2RenderingContext;
  config: Readonly<RendererConfig>;
  frameIndex: number;
  timeSeconds: number;
  deltaTimeMs: number;
  width: number;
  height: number;
  colorTexture: WebGLTexture;
  depthTexture: WebGLTexture;
  normalTexture: WebGLTexture;
};

export type WebGl2InjectionStage = {
  name: string;
  injectionPoint: WebGl2InjectionPoint;
  execute: (context: WebGl2InjectionContext) => void;
};
```

## Runtime behavior

- Stages execute in array order.
- Stage failures are isolated; the pipeline logs a warning and continues.
- Per-stage CPU timings are emitted as `webgl2-stage-${stage.name}`.

## Example

```ts
const engine = new RendererEngine(canvas, config, camera, {
  webGl2Stages: [
    {
      name: 'my-custom-pass',
      injectionPoint: 'pre-composite',
      execute: ({ gl, width, height }) => {
        gl.viewport(0, 0, width, height);
        // Bind custom program, textures, uniforms, then draw
      },
    },
  ],
});
```

## Guidance

- Prefer WebGPU for advanced production features.
- Use WebGL2 injection for fallback-specific customization where API parity is not required.
- Keep stage names stable so telemetry and profiling remain comparable across runs.