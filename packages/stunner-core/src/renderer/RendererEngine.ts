import { createRendererConfig, type RendererConfig } from './config/RendererConfig';
import { Camera } from '../camera/Camera';
import { RendererMetricsStore, type FrameMetrics } from './metrics/RendererMetrics';
import { PostProcessingGraph } from './post/PostProcessingGraph';
import { WebGl2PreviewRenderer } from './webgl/WebGl2PreviewRenderer';
import { WebGl2DeferredPipeline, type WebGl2InjectionStage } from './webgl2/WebGl2DeferredPipeline';
import {
  WebGpuPostGraph,
  type WebGpuPostGraphShaderOverrides,
  type WebGpuStage,
  type WebGpuStageFailurePolicy,
} from './post/WebGpuPostGraph';
import type { RenderScene } from './mesh/SceneTypes';
export type RenderBackend = 'webgpu' | 'webgl2';

export type RendererFrameHookContext = {
  backend: RenderBackend;
  device: GPUDevice | null;
  frameIndex: number;
  timeSeconds: number;
  deltaTimeMs: number;
  config: Readonly<RendererConfig>;
};

export type RendererAfterFrameHookContext = RendererFrameHookContext & {
  passTimings: FrameMetrics['passTimings'];
  frameTimeMs: number;
};

export type RendererFrameHooks = {
  beforeFrame?: (context: RendererFrameHookContext) => void;
  afterFrame?: (context: RendererAfterFrameHookContext) => void;
  onError?: (phase: 'beforeFrame' | 'afterFrame', error: unknown, context: RendererFrameHookContext) => void;
};

type GpuContext = {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
};

export type RendererEngineOptions = {
  webGpuOnly?: boolean;
  webGl2Only?: boolean;
  preferredBackend?: RenderBackend;
  onBackendChanged?: (backend: RenderBackend) => void;
  webGpuShaderOverrides?: WebGpuPostGraphShaderOverrides;
  frameHooks?: RendererFrameHooks;
  webGpuStages?: WebGpuStage[];
  webGpuStageFailurePolicy?: WebGpuStageFailurePolicy;
  webGpuStageCpuBudgetMs?: number;
  webGpuWarnOnExternalLayoutMismatch?: boolean;
  webGl2Stages?: WebGl2InjectionStage[];
};

export class RendererEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly camera: Camera;
  private config: RendererConfig;
  private backend: RenderBackend | null = null;
  private gpu: GpuContext | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private running = false;
  private animationFrameId = 0;
  private startTime = 0;
  private frameIndex = 0;
  private resizeObserver: ResizeObserver | null = null;
  private readonly metrics = new RendererMetricsStore();
  private scene: RenderScene | null = null;
  private cpuPostGraph: PostProcessingGraph | null = null;
  private webGpuPostGraph: WebGpuPostGraph | null = null;
  private webGl2DeferredPipeline: WebGl2DeferredPipeline | null = null;
  private webGl2PreviewRenderer: WebGl2PreviewRenderer | null = null;
  private lastTimestamp = 0;
  private readonly options: RendererEngineOptions;
  private readonly frameHooks: RendererFrameHooks;
  private lastWebGpuInitFailureReason: string | null = null;
  private lastWebGl2InitFailureReason: string | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    config?: RendererConfig,
    camera?: Camera,
    options?: RendererEngineOptions,
  ) {
    this.canvas = canvas;
    this.camera = camera ?? new Camera({ location: [0, 1.2, 1.5] });
    this.config = config ?? createRendererConfig('high');
    this.options = options ?? {};
    this.frameHooks = this.options.frameHooks ?? {};
  }
  updateConfig(config: RendererConfig): void {
    this.config = config;
  }
  setScene(scene: RenderScene): void {
    this.scene = scene;
    if (this.webGpuPostGraph) {
      this.webGpuPostGraph.setScene(scene);
    }
  }
  getConfig(): RendererConfig {
    return this.config;
  }
  getLatestFrameMetrics(): FrameMetrics | null {
    return this.metrics.latest();
  }
  async start(): Promise<RenderBackend> {
    if (this.running && this.backend) {
      return this.backend;
    }
    const previousBackend = this.backend;
    const initialized = await this.initializeBackend();
    if (!initialized || !this.backend) {
      if (this.options.webGl2Only) {
        const reason = this.lastWebGl2InitFailureReason ?? 'Unknown WebGL2 initialization failure.';
        console.error(`[RendererEngine] WebGL2 backend startup failed: ${reason}`);
        throw new Error(`WebGL2 backend is not supported in this environment. ${reason}`);
      }
      if (this.options.webGpuOnly) {
        const reason = this.lastWebGpuInitFailureReason ?? 'Unknown WebGPU initialization failure.';
        console.error(`[RendererEngine] WebGPU backend startup failed: ${reason}`);
        throw new Error(`WebGPU backend is not supported in this environment. ${reason}`);
      }
      const webGpuReason = this.lastWebGpuInitFailureReason ?? 'not attempted';
      const webGl2Reason = this.lastWebGl2InitFailureReason ?? 'not attempted';
      const compositeReason = `WebGPU: ${webGpuReason}; WebGL2: ${webGl2Reason}`;
      console.error(`[RendererEngine] Backend startup failed: ${compositeReason}`);
      throw new Error(`No supported rendering backend found (WebGPU or WebGL2). ${compositeReason}`);
    }

    if (previousBackend !== this.backend) {
      this.options.onBackendChanged?.(this.backend);
    }

    console.info(
      `[RendererEngine] Started with ${this.backend.toUpperCase()} (${this.canvas.width}x${this.canvas.height}).`,
    );
    if (this.backend === 'webgl2') {
      console.warn(
        '[RendererEngine] WebGL2 is running a deferred fallback path with reduced feature parity compared to WebGPU.',
      );
    }

    this.running = true;
    this.startTime = performance.now();
    this.lastTimestamp = this.startTime;
    this.frameIndex = 0;
    this.observeResize();
    this.resize();
    if (this.backend === 'webgpu' && this.gpu) {
      this.webGpuPostGraph = new WebGpuPostGraph(
        this.gpu.device,
        this.gpu.context,
        this.gpu.format,
        this.camera,
        {
          shaderOverrides: this.options.webGpuShaderOverrides,
          stages: this.options.webGpuStages,
          stageFailurePolicy: this.options.webGpuStageFailurePolicy,
          stageCpuBudgetMs: this.options.webGpuStageCpuBudgetMs,
          warnOnExternalLayoutMismatch: this.options.webGpuWarnOnExternalLayoutMismatch,
        },
      );
      this.webGpuPostGraph.resize(this.canvas.width, this.canvas.height);
      if (this.scene) {
        this.webGpuPostGraph.setScene(this.scene);
      }
      this.cpuPostGraph = null;
      this.webGl2DeferredPipeline = null;
      this.webGl2PreviewRenderer = null;
    } else {
      this.cpuPostGraph = new PostProcessingGraph(null);
      this.webGpuPostGraph = null;
      this.webGl2DeferredPipeline = this.gl
        ? new WebGl2DeferredPipeline(this.gl, this.camera, this.options.webGl2Stages)
        : null;
      this.webGl2PreviewRenderer = this.gl ? new WebGl2PreviewRenderer(this.gl, this.camera) : null;
      this.webGl2DeferredPipeline?.resize(this.canvas.width, this.canvas.height);
    }
    this.animationFrameId = requestAnimationFrame(this.loop);
    return this.backend;
  }
  dispose(): void {
    this.running = false;
    if (this.animationFrameId !== 0) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = 0;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    window.removeEventListener('resize', this.handleWindowResize);
    this.gpu = null;
    this.gl = null;
    this.cpuPostGraph = null;
    this.webGpuPostGraph = null;
    this.webGl2DeferredPipeline?.dispose();
    this.webGl2DeferredPipeline = null;
    this.webGl2PreviewRenderer?.dispose();
    this.webGl2PreviewRenderer = null;
    this.backend = null;
  }
  private async initializeBackend(): Promise<boolean> {
    if (this.options.webGpuOnly && this.options.webGl2Only) {
      throw new Error('RendererEngine options conflict: webGpuOnly and webGl2Only cannot both be true.');
    }

    if (this.options.webGpuOnly) {
      return this.initializeWebGpu();
    }

    if (this.options.webGl2Only) {
      return this.initializeWebGl2();
    }

    if (this.options.preferredBackend === 'webgl2') {
      if (this.initializeWebGl2()) {
        return true;
      }
      return this.initializeWebGpu();
    }

    if (this.options.preferredBackend === 'webgpu') {
      if (await this.initializeWebGpu()) {
        return true;
      }
      return this.initializeWebGl2();
    }

    if (await this.initializeWebGpu()) {
      return true;
    }

    return this.initializeWebGl2();
  }
  private async initializeWebGpu(): Promise<boolean> {
    this.lastWebGpuInitFailureReason = null;
    const gpuApi = navigator.gpu;
    if (!gpuApi) {
      this.lastWebGpuInitFailureReason = 'navigator.gpu is unavailable.';
      return false;
    }
    const adapter = await gpuApi.requestAdapter();
    if (!adapter) {
      this.lastWebGpuInitFailureReason = 'No GPU adapter was returned by navigator.gpu.requestAdapter().';
      return false;
    }
    const device = await adapter.requestDevice();
    if (!device) {
      this.lastWebGpuInitFailureReason = 'No GPU device was returned by adapter.requestDevice().';
      return false;
    }
    const context = this.canvas.getContext('webgpu');
    if (!context) {
      this.lastWebGpuInitFailureReason = 'Canvas could not provide a WebGPU context.';
      return false;
    }
    const format = gpuApi.getPreferredCanvasFormat();
    context.configure({
      device,
      format,
      alphaMode: 'opaque',
    });
    this.gpu = { device, context, format };
    this.backend = 'webgpu';
    return true;
  }
  private initializeWebGl2(): boolean {
    this.lastWebGl2InitFailureReason = null;
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      this.lastWebGl2InitFailureReason = 'Canvas could not provide a WebGL2 rendering context.';
      return false;
    }
    gl.disable(gl.DEPTH_TEST);
    this.gl = gl;
    this.backend = 'webgl2';
    return true;
  }
  private observeResize(): void {
    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.canvas);
    window.addEventListener('resize', this.handleWindowResize);
  }
  private readonly handleWindowResize = (): void => {
    this.resize();
  };
  private resize(): void {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * pixelRatio));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * pixelRatio));
    this.camera.setAspectRatio(width / height);
    if (this.canvas.width === width && this.canvas.height === height) {
      return;
    }
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.gl) {
      this.gl.viewport(0, 0, width, height);
    }
    if (this.webGpuPostGraph) {
      this.webGpuPostGraph.resize(width, height);
    }
    if (this.webGl2DeferredPipeline) {
      this.webGl2DeferredPipeline.resize(width, height);
    }
  }
  private readonly loop = (timestamp: number): void => {
    if (!this.running) {
      return;
    }
    const frameStart = performance.now();
    const deltaTimeMs = Math.max(0, timestamp - this.lastTimestamp);
    this.lastTimestamp = timestamp;
    const elapsedSeconds = (timestamp - this.startTime) / 1000;
    const hookContext: RendererFrameHookContext = {
      backend: this.backend ?? 'webgl2',
      device: this.gpu?.device ?? null,
      frameIndex: this.frameIndex,
      timeSeconds: elapsedSeconds,
      deltaTimeMs,
      config: this.config,
    };
    this.invokeBeforeFrameHook(hookContext);
    const passTimings = this.drawFrame(elapsedSeconds, deltaTimeMs);
    const frameTimeMs = performance.now() - frameStart;
    this.metrics.addFrame({
      frameIndex: this.frameIndex,
      frameIntervalMs: deltaTimeMs,
      frameTimeMs,
      passTimings,
    });
    this.invokeAfterFrameHook(hookContext, passTimings, frameTimeMs);
    this.frameIndex += 1;
    this.animationFrameId = requestAnimationFrame(this.loop);
  };

  private invokeBeforeFrameHook(context: RendererFrameHookContext): void {
    if (!this.frameHooks.beforeFrame) {
      return;
    }
    try {
      this.frameHooks.beforeFrame(context);
    } catch (error: unknown) {
      this.handleFrameHookError('beforeFrame', error, context);
    }
  }

  private invokeAfterFrameHook(
    context: RendererFrameHookContext,
    passTimings: FrameMetrics['passTimings'],
    frameTimeMs: number,
  ): void {
    if (!this.frameHooks.afterFrame) {
      return;
    }
    const afterContext: RendererAfterFrameHookContext = {
      ...context,
      passTimings,
      frameTimeMs,
    };
    try {
      this.frameHooks.afterFrame(afterContext);
    } catch (error: unknown) {
      this.handleFrameHookError('afterFrame', error, context);
    }
  }

  private handleFrameHookError(
    phase: 'beforeFrame' | 'afterFrame',
    error: unknown,
    context: RendererFrameHookContext,
  ): void {
    if (this.frameHooks.onError) {
      this.frameHooks.onError(phase, error, context);
      return;
    }
    console.warn(`RendererEngine ${phase} hook failed.`, error);
  }
  private drawFrame(timeSeconds: number, deltaTimeMs: number): FrameMetrics['passTimings'] {
    const effectiveConfig = this.getBackendAdjustedConfig(this.config);

    if (this.backend === 'webgpu' && this.webGpuPostGraph) {
      return this.webGpuPostGraph.render(effectiveConfig, timeSeconds, deltaTimeMs, this.frameIndex);
    }
    if (this.backend === 'webgl2' && this.gl && this.cpuPostGraph) {
      if (this.webGl2DeferredPipeline) {
        try {
          return this.webGl2DeferredPipeline.render(
            this.scene,
            effectiveConfig,
            timeSeconds,
            deltaTimeMs,
            this.frameIndex,
          );
        } catch (error: unknown) {
          console.warn('[RendererEngine] WebGL2 deferred pipeline failed; falling back to preview path.', error);
        }
      }

      if (this.webGl2PreviewRenderer) {
        try {
          return this.webGl2PreviewRenderer.render(this.scene, effectiveConfig);
        } catch (error: unknown) {
          console.warn('[RendererEngine] WebGL2 scene renderer failed; falling back to CPU clear path.', error);
        }
      }

      const pipeline = this.cpuPostGraph.execute(effectiveConfig, this.frameIndex, deltaTimeMs, {
        lights: this.scene?.lights ?? [],
        timeSeconds,
        viewportWidth: this.canvas.width,
        viewportHeight: this.canvas.height,
        cameraLocation: this.camera.getLocation(),
        cameraForward: this.camera.forwardDir(),
        shadowOcclusionHint: this.estimateSceneShadowOcclusionHint(),
      });
      const clearStart = performance.now();
      this.gl.clearColor(pipeline.finalColor[0], pipeline.finalColor[1], pipeline.finalColor[2], 1);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      const timings = [...pipeline.timings];
      timings.push({
        passName: 'final-clear',
        cpuTimeMs: performance.now() - clearStart,
      });
      return timings;
    }
    return [];
  }

  private getBackendAdjustedConfig(config: RendererConfig): RendererConfig {
    if (this.backend !== 'webgl2') {
      return config;
    }

    const maxPointLights = Math.max(1, Math.round(config.webgl2.maxPointLights));
    const maxSpotLights = Math.max(0, Math.round(config.webgl2.maxSpotLights));
    const maxAreaLights = Math.max(0, Math.round(config.webgl2.maxAreaLights));

    return {
      ...config,
      lights: {
        ...config.lights,
        maxPointLights: Math.min(config.lights.maxPointLights, maxPointLights),
        maxSpotLights: Math.min(config.lights.maxSpotLights, maxSpotLights),
        maxAreaLights: Math.min(config.lights.maxAreaLights, maxAreaLights),
      },
    };
  }

  private estimateSceneShadowOcclusionHint(): number {
    if (!this.scene || this.scene.meshes.length === 0 || !this.config.shadows.enabled) {
      return 0;
    }

    let receiverY = Number.POSITIVE_INFINITY;
    let receiverFound = false;
    const casters: Array<{ x: number; y: number; z: number; radius: number }> = [];

    for (const mesh of this.scene.meshes) {
      const transform = mesh.transform;
      if (!transform) {
        continue;
      }

      const x = transform[12];
      const y = transform[13];
      const z = transform[14];
      const scaleX = Math.hypot(transform[0], transform[1], transform[2]);
      const scaleY = Math.hypot(transform[4], transform[5], transform[6]);
      const scaleZ = Math.hypot(transform[8], transform[9], transform[10]);
      const radius = Math.max(0.01, Math.max(scaleX, scaleY, scaleZ));

      const isFlatSurface = scaleY < Math.max(0.08, scaleX * 0.2) && scaleY < Math.max(0.08, scaleZ * 0.2);
      if (mesh.material.receivesShadows && isFlatSurface && y < receiverY) {
        receiverY = y;
        receiverFound = true;
      }

      if (!mesh.material.transparent && mesh.material.castsShadows) {
        casters.push({ x, y, z, radius });
      }
    }

    if (!receiverFound || casters.length === 0) {
      return 0;
    }

    let occlusion = 0;
    for (const caster of casters) {
      const height = caster.y - receiverY;
      if (height <= 0.06) {
        continue;
      }

      const cameraDx = this.camera.getLocation()[0] - caster.x;
      const cameraDz = this.camera.getLocation()[2] - caster.z;
      const cameraDistance = Math.hypot(cameraDx, cameraDz);
      const distanceFactor = 1 / (1 + cameraDistance * 0.08);
      const heightFactor = Math.max(0, 1 - height * 0.22);
      const sizeFactor = Math.min(1, caster.radius * 0.65);
      occlusion += heightFactor * sizeFactor * distanceFactor;
    }

    return Math.max(0, Math.min(1, occlusion * 0.6));
  }
}
