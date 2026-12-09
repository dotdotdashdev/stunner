# A minimal fullscreen stage before composite

This example desaturates the HDR scene color. It uses `textureLoad` with fragment pixel coordinates and copies a separate render attachment into both original composite inputs. The rest of Stunner's pipeline still handles color grading and presentation.

```ts
import type { RendererEngineOptions } from '@dotdotdash/stunner-core';

type Stage = NonNullable<RendererEngineOptions['webGpuStages']>[number];
type TextureHandle = { texture: GPUTexture; view: GPUTextureView; format: GPUTextureFormat };

const shader = `
  @group(0) @binding(0) var sourceColor: texture_2d<f32>;

  @vertex fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corners = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
    return vec4f(corners[index], 0, 1);
  }

  @fragment fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let color = textureLoad(sourceColor, vec2i(position.xy), 0);
    let luma = dot(color.rgb, vec3f(0.2126, 0.7152, 0.0722));
    return vec4f(mix(color.rgb, vec3f(luma), 0.8), color.a);
  }
`;

export function createDesaturationPost(isEnabled: () => boolean) {
  let state: {
    device: GPUDevice;
    format: GPUTextureFormat;
    pipeline: GPURenderPipeline;
    output?: { texture: GPUTexture; view: GPUTextureView };
  } | undefined;

  function dispose() {
    state?.output?.texture.destroy();
    state = undefined;
  }

  const hdrResources = [
    { name: 'motion-blur', kind: 'texture-handle' as const },
    { name: 'dof', kind: 'texture-handle' as const },
  ];
  const stage: Stage = {
    name: 'app-desaturation',
    injectionPoint: 'pre-composite',
    enabled: isEnabled,
    reads: hdrResources,
    writes: hdrResources,
    execute({ device, encoder, width, height, resources }) {
      const motion = resources.require<TextureHandle>('motion-blur');
      const dof = resources.require<TextureHandle>('dof');
      const format = motion.format;
      if (!state || state.device !== device || state.format !== format) {
        dispose();
        const module = device.createShaderModule({ code: shader });
        state = {
          device,
          format,
          pipeline: device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'vertexMain' },
            fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
          }),
        };
      }
      if (!state.output || state.output.texture.width !== width || state.output.texture.height !== height) {
        state.output?.texture.destroy();
        const texture = device.createTexture({
          size: { width, height },
          format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        state.output = { texture, view: texture.createView() };
      }

      const bindGroup = device.createBindGroup({
        layout: state.pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: motion.view }],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: state.output.view, loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(state.pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();

      const size = { width, height, depthOrArrayLayers: 1 };
      encoder.copyTextureToTexture({ texture: state.output.texture }, { texture: motion.texture }, size);
      encoder.copyTextureToTexture({ texture: state.output.texture }, { texture: dof.texture }, size);
    },
  };

  return { stage, dispose };
}
```

Create the pass before constructing `RendererEngine`, add `post.stage` to your existing stage list, and call `post.dispose()` after stopping the renderer. Also call it from the app's invalidation handler when `requiresSceneReinit` is true; the next enabled execution rebuilds the state. The `isEnabled` callback can read current UI state via a ref or mutable option.

This example assumes the matching `dof` and `motion-blur` engine textures of Stunner `0.5.0`. It leaves their registry handles in place so another pass can read the updated pixels. If you combine it with a stage that replaces those names, keep track of the original engine destinations and make sure the last pass copies its result there. Check formats, dimensions, and copy usage before adapting the example to other resource slots.
