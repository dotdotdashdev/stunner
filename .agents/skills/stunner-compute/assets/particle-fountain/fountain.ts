import { createCone, createDefaultMaterial, type RendererEngineOptions, type SceneInstancedMesh } from '@dotdotdash/stunner-core';
import shader from './fountain.wgsl?raw';

export const CAPACITY = 100_000;
export const STAGE_NAME = 'fountain-simulation';
const WORKGROUP_SIZE = 128; // Match @workgroup_size in fountain.wgsl.
const PARTICLE_STRIDE = 32;
const MATRIX_STRIDE = 64;
const CUSTOM_STRIDE = 48;
const UNIFORM_SIZE = 16;

type Stage = NonNullable<RendererEngineOptions['webGpuStages']>[number];
type StageContext = Parameters<Stage['execute']>[0];

export function createFountain(device: GPUDevice, count: number) {
  const module = device.createShaderModule({ label: STAGE_NAME, code: shader });
  const pipeline = device.createComputePipeline({
    label: STAGE_NAME,
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });
  const particles = device.createBuffer({
    label: 'fountain particle state',
    size: CAPACITY * PARTICLE_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const matrices = device.createBuffer({
    label: 'fountain instance matrices',
    size: CAPACITY * MATRIX_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX,
  });
  const custom = device.createBuffer({
    label: 'fountain instance attributes',
    size: CAPACITY * CUSTOM_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX,
  });
  const uniforms = device.createBuffer({
    label: 'fountain step uniforms',
    size: UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: particles } },
      { binding: 1, resource: { buffer: matrices } },
      { binding: 2, resource: { buffer: custom } },
      { binding: 3, resource: { buffer: uniforms } },
    ],
  });

  function boundedCount(value: number) {
    return Math.max(1, Math.min(CAPACITY, Math.floor(value)));
  }

  const drawSource = {
    mode: 'gpuExternal' as const,
    instanceCount: boundedCount(count),
    instanceBuffers: [
      {
        buffer: matrices,
        layout: {
          arrayStride: MATRIX_STRIDE,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 4, offset: 0, format: 'float32x4' },
            { shaderLocation: 5, offset: 16, format: 'float32x4' },
            { shaderLocation: 6, offset: 32, format: 'float32x4' },
            { shaderLocation: 7, offset: 48, format: 'float32x4' },
          ],
        },
      },
      {
        buffer: custom,
        layout: {
          arrayStride: CUSTOM_STRIDE,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 8, offset: 0, format: 'float32x4' },
            { shaderLocation: 9, offset: 16, format: 'float32x4' },
            { shaderLocation: 10, offset: 32, format: 'float32' },
          ],
        },
      },
    ],
    worldBounds: { center: [0, 2.5, 0], radius: 8 },
  } satisfies NonNullable<SceneInstancedMesh['drawSource']>;

  const mesh: SceneInstancedMesh = {
    geometry: createCone({ baseRadius: 0.55, height: 1, radialSegments: 3, heightSegments: 1 }),
    material: createDefaultMaterial({
      baseColor: [0.95, 0.98, 1, 1],
      emissive: [0.015, 0.06, 0.07],
      castsShadows: false,
      receivesShadows: false,
    }),
    instanceTransforms: [],
    drawSource,
  };

  const uniformData = new ArrayBuffer(UNIFORM_SIZE);
  const uniformFloats = new Float32Array(uniformData);
  const uniformWords = new Uint32Array(uniformData);
  let lastFrame = -1;
  let stepIndex = 0;
  let pendingReset = true;

  return {
    device,
    mesh,
    get stepsSinceReset() {
      return stepIndex;
    },
    setCount(value: number) {
      const nextCount = boundedCount(value);
      if (drawSource.instanceCount === nextCount) return;
      drawSource.instanceCount = nextCount;
      pendingReset = true;
    },
    reset() {
      pendingReset = true;
    },
    step(context: StageContext, paused: boolean) {
      if (context.frameIndex === lastFrame || (paused && !pendingReset)) return;
      lastFrame = context.frameIndex;

      if (pendingReset) {
        context.encoder.clearBuffer(particles);
        stepIndex = 0;
        pendingReset = false;
      }
      uniformFloats[0] = paused ? 0 : Math.min(1 / 30, context.deltaTimeMs / 1000);
      uniformWords[1] = drawSource.instanceCount;
      uniformWords[2] = stepIndex++;
      device.queue.writeBuffer(uniforms, 0, uniformData);

      const pass = context.encoder.beginComputePass({ label: STAGE_NAME });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(drawSource.instanceCount / WORKGROUP_SIZE));
      pass.end();
    },
    dispose() {
      particles.destroy();
      matrices.destroy();
      custom.destroy();
      uniforms.destroy();
    },
  };
}
