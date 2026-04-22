import { createRendererConfig, type RendererConfig } from './config/RendererConfig';
import { Camera } from '../camera/Camera';
import { RendererMetricsStore, type FrameMetrics } from './metrics/RendererMetrics';
import { WebGl2DeferredPipeline, type WebGl2InjectionStage } from './webgl2/WebGl2DeferredPipeline';
import {
  WebGpuPostGraph,
  type WebGpuPostGraphShaderOverrides,
  type WebGpuStage,
  type WebGpuStageFailurePolicy,
} from './post/WebGpuPostGraph';
import type { RenderScene } from './mesh/SceneTypes';
import type { PbrMaterial } from './mesh/MaterialTypes';
import type { MeshGeometry } from './mesh/MeshTypes';
export type RenderBackend = 'webgpu' | 'webgl2';

export type RendererFrameHookContext = {
  backend: RenderBackend;
  device: GPUDevice | null;
  frameIndex: number;
  timeSeconds: number;
  deltaTimeMs: number;
  config: Readonly<RendererConfig>;
  /** World-space camera location for this frame. Useful for updating
   *  camera-facing geometry (e.g. `SkyBillboard`) without holding a
   *  reference to the engine's camera. */
  cameraLocation: [number, number, number];
};

export type RendererAfterFrameHookContext = RendererFrameHookContext & {
  passTimings: FrameMetrics['passTimings'];
  frameTimeMs: number;
};

export type RendererInvalidationReason =
  | 'backend-changed'
  | 'pipeline-layout-changed'
  | 'render-targets-recreated'
  | 'device-lost'
  | 'context-lost';

export type RendererInvalidationEvent = {
  reason: RendererInvalidationReason;
  backend: RenderBackend;
  generation: number;
  requiresSceneReinit: boolean;
  detail?: string;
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
  onRendererInvalidated?: (event: RendererInvalidationEvent) => void;
  webGpuShaderOverrides?: WebGpuPostGraphShaderOverrides;
  frameHooks?: RendererFrameHooks;
  webGpuStages?: WebGpuStage[];
  webGpuStageFailurePolicy?: WebGpuStageFailurePolicy;
  webGpuStageCpuBudgetMs?: number;
  webGpuWarnOnExternalLayoutMismatch?: boolean;
  webGl2Stages?: WebGl2InjectionStage[];
};

export class RendererEngine {
  private static readonly RENDER_TARGET_INVALIDATION_THROTTLE_MS = 250;
  private static readonly ESTIMATED_TEXTURE_BYTES_PER_ASSET = 1024 * 1024 * 4;
  private static readonly ESTIMATED_PIPELINE_BASE_BYTES = 2 * 1024 * 1024;
  private static readonly ESTIMATED_PIPELINE_INSTANCING_BYTES = 1024 * 1024;
  private static readonly ESTIMATED_PIPELINE_RIGGED_BYTES = 1024 * 1024;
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
  private webGpuPostGraph: WebGpuPostGraph | null = null;
  private webGl2DeferredPipeline: WebGl2DeferredPipeline | null = null;
  private lastTimestamp = 0;
  private readonly options: RendererEngineOptions;
  private readonly frameHooks: RendererFrameHooks;
  private lastWebGpuInitFailureReason: string | null = null;
  private lastWebGl2InitFailureReason: string | null = null;
  private invalidationGeneration = 0;
  private lastRenderTargetInvalidationTimeMs = -Infinity;
  private deviceGeneration = 0;
  private cachedBackendAdjustedConfig: RendererConfig | null = null;
  private cachedBackendAdjustedConfigSource: RendererConfig | null = null;
  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    console.warn('[RendererEngine] WebGL2 context lost.');
    if (this.backend === 'webgl2') {
      this.emitRendererInvalidation('context-lost', 'webgl2', true);
    }
  };
  private readonly handleContextRestored = (): void => {
    console.info('[RendererEngine] WebGL2 context restored.');
  };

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
    this.cachedBackendAdjustedConfig = null;
    this.cachedBackendAdjustedConfigSource = null;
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
  getDynamicGpuMemoryUsageBytes(): number | null {
    if (this.backend === 'webgpu' && this.webGpuPostGraph) {
      return this.webGpuPostGraph.getDynamicGpuMemoryUsageBytes();
    }
    if (this.backend === 'webgl2') {
      return this.estimateWebGl2DynamicGpuMemoryUsageBytes(this.scene);
    }
    return null;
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
      this.emitRendererInvalidation('backend-changed', this.backend, true, 'Renderer backend changed.');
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
          onInvalidation: ({ reason, requiresSceneReinit, detail }) => {
            this.emitRendererInvalidation(reason, 'webgpu', requiresSceneReinit, detail);
          },
        },
      );
      this.webGpuPostGraph.resize(this.canvas.width, this.canvas.height);
      if (this.scene) {
        this.webGpuPostGraph.setScene(this.scene);
      }
      this.webGl2DeferredPipeline = null;
    } else {
      this.webGpuPostGraph = null;
      this.webGl2DeferredPipeline = this.gl
        ? new WebGl2DeferredPipeline(this.gl, this.camera, this.options.webGl2Stages)
        : null;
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
    // Bump the device generation so any in-flight device.lost promise
    // captured against the previous device is ignored when it resolves.
    this.deviceGeneration += 1;
    this.cachedBackendAdjustedConfig = null;
    this.cachedBackendAdjustedConfigSource = null;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.gpu = null;
    this.gl = null;
    this.webGpuPostGraph?.dispose();
    this.webGpuPostGraph = null;
    this.webGl2DeferredPipeline?.dispose();
    this.webGl2DeferredPipeline = null;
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
    // Request the highest binding/buffer limits the adapter advertises.
    // Defaults cap storage buffer bindings at 128 MiB and storage buffers
    // themselves at 256 MiB, which is too small for high-resolution
    // simulations (e.g. ocean field at 2048\u00b2 needs ~134 MB per binding).
    // Falling back silently is fine \u2014 if a limit cannot be raised the
    // device is created with the default and the offending feature has to
    // honour the lower ceiling.
    const adapterLimits = adapter.limits;
    const requiredLimits: Record<string, number> = {};
    const maybeRaise = (key: keyof GPUSupportedLimits): void => {
      const value = adapterLimits[key];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        requiredLimits[key as string] = value;
      }
    };
    maybeRaise('maxStorageBufferBindingSize');
    maybeRaise('maxBufferSize');
    maybeRaise('maxStorageBuffersPerShaderStage');
    maybeRaise('maxComputeWorkgroupStorageSize');
    maybeRaise('maxComputeInvocationsPerWorkgroup');

    let device: GPUDevice | null = null;
    try {
      device = await adapter.requestDevice({ requiredLimits });
    } catch (error: unknown) {
      console.warn(
        '[RendererEngine] requestDevice with raised limits failed; retrying with defaults.',
        error,
      );
      device = await adapter.requestDevice();
    }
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
    this.deviceGeneration += 1;
    const deviceGenerationAtCreate = this.deviceGeneration;
    device.lost.then((info) => {
      // Ignore stale device-lost callbacks from devices that have since been
      // replaced (backend switch, reinit). Without this guard the closure
      // pins `this` and emits invalidations against a stale device.
      if (this.deviceGeneration !== deviceGenerationAtCreate) {
        return;
      }
      console.warn('[RendererEngine] GPU device lost:', info.message);
      if (this.backend === 'webgpu' && this.gpu?.device === device) {
        this.emitRendererInvalidation('device-lost', 'webgpu', true, info.message);
      }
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
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    return true;
  }
  private observeResize(): void {
    // ResizeObserver covers all canvas sizing changes (including those caused
    // by window resizes via CSS layout). A separate window 'resize' listener
    // would only duplicate the work and double-trip the invalidation throttle.
    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.canvas);
  }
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
    const backend = this.backend;
    if (!backend) {
      return;
    }
    const nowMs = performance.now();
    const elapsedMs = nowMs - this.lastRenderTargetInvalidationTimeMs;
    if (elapsedMs < RendererEngine.RENDER_TARGET_INVALIDATION_THROTTLE_MS) {
      return;
    }
    this.lastRenderTargetInvalidationTimeMs = nowMs;
    this.emitRendererInvalidation(
      'render-targets-recreated',
      backend,
      false,
      `Renderer targets resized to ${width}x${height}.`,
    );
  }
  private readonly loop = (timestamp: number): void => {
    if (!this.running) {
      return;
    }
    const frameStart = performance.now();
    const deltaTimeMs = Math.max(0, timestamp - this.lastTimestamp);
    this.lastTimestamp = timestamp;
    const elapsedSeconds = (timestamp - this.startTime) / 1000;
    const cameraLoc = this.camera.getDisplayLocation();
    const hookContext: RendererFrameHookContext = {
      backend: this.backend ?? 'webgl2',
      device: this.gpu?.device ?? null,
      frameIndex: this.frameIndex,
      timeSeconds: elapsedSeconds,
      deltaTimeMs,
      config: this.config,
      cameraLocation: [cameraLoc[0], cameraLoc[1], cameraLoc[2]],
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
    if (this.backend === 'webgl2' && this.gl) {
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
          console.warn('[RendererEngine] WebGL2 deferred pipeline failed; falling back to clear path.', error);
        }
      }

      const clearStart = performance.now();
      const clearColor = effectiveConfig.environment.skyEnabled
        ? effectiveConfig.environment.skyColorAboveHorizon
        : ([0, 0, 0] as [number, number, number]);
      this.gl.clearColor(clearColor[0], clearColor[1], clearColor[2], 1);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      return [
        {
        passName: 'final-clear',
        cpuTimeMs: performance.now() - clearStart,
        },
      ];
    }
    return [];
  }

  private getBackendAdjustedConfig(config: RendererConfig): RendererConfig {
    if (this.backend !== 'webgl2') {
      return config;
    }

    // Cache the adjusted config: the WebGL2 light caps are static after init
    // and the only path that mutates `this.config` (`updateConfig`) clears
    // the cache. Avoiding the per-frame spread saves one full config-tree
    // allocation in the hot loop.
    if (
      this.cachedBackendAdjustedConfig !== null &&
      this.cachedBackendAdjustedConfigSource === config
    ) {
      return this.cachedBackendAdjustedConfig;
    }

    const maxPointLights = Math.max(1, Math.round(config.webgl2.maxPointLights));
    const maxSpotLights = Math.max(0, Math.round(config.webgl2.maxSpotLights));
    const maxAreaLights = Math.max(0, Math.round(config.webgl2.maxAreaLights));

    const adjusted: RendererConfig = {
      ...config,
      lights: {
        ...config.lights,
        maxPointLights: Math.min(config.lights.maxPointLights, maxPointLights),
        maxSpotLights: Math.min(config.lights.maxSpotLights, maxSpotLights),
        maxAreaLights: Math.min(config.lights.maxAreaLights, maxAreaLights),
      },
    };
    this.cachedBackendAdjustedConfigSource = config;
    this.cachedBackendAdjustedConfig = adjusted;
    return adjusted;
  }

  private emitRendererInvalidation(
    reason: RendererInvalidationReason,
    backend: RenderBackend,
    requiresSceneReinit: boolean,
    detail?: string,
  ): void {
    this.invalidationGeneration += 1;
    this.options.onRendererInvalidated?.({
      reason,
      backend,
      generation: this.invalidationGeneration,
      requiresSceneReinit,
      detail,
    });
  }

  private estimateWebGl2DynamicGpuMemoryUsageBytes(scene: RenderScene | null): number {
    if (!scene) {
      return 0;
    }

    const uniqueGeometries = new Set<MeshGeometry>();
    const uniqueMaterials = new Set<PbrMaterial>();
    const uniqueTextureUrls = new Set<string>();
    let instanceBytes = 0;
    let hasInstancing = false;
    let hasRiggedGeometry = false;

    const resolveTextureUrl = (material: PbrMaterial, slot: keyof PbrMaterial['textures']): string | undefined => {
      const textureId = material.textureIds?.[slot];
      if (textureId) {
        const resolvedFromLibrary = scene.textureLibrary?.[textureId];
        if (resolvedFromLibrary) {
          return resolvedFromLibrary;
        }
      }
      return material.textures[slot];
    };

    const collectMaterial = (material: PbrMaterial): void => {
      uniqueMaterials.add(material);
      const slots: Array<keyof PbrMaterial['textures']> = [
        'baseColor', 'orm', 'ao', 'rm', 'roughness', 'metallic', 'anisotropy', 'normal', 'emissive',
      ];
      for (const slot of slots) {
        const url = resolveTextureUrl(material, slot);
        if (url) {
          uniqueTextureUrls.add(url);
        }
      }
      const baseColorArrayId = material.textureArrayIds?.baseColor;
      if (baseColorArrayId) {
        const urls = scene.textureArrayLibrary?.[baseColorArrayId] ?? [];
        for (const url of urls) {
          if (url) {
            uniqueTextureUrls.add(url);
          }
        }
      }
    };

    for (const mesh of scene.meshes) {
      uniqueGeometries.add(mesh.geometry);
      collectMaterial(mesh.material);
      if (mesh.geometry.skinning) {
        hasRiggedGeometry = true;
      }
    }

    for (const mesh of scene.instancedMeshes ?? []) {
      uniqueGeometries.add(mesh.geometry);
      collectMaterial(mesh.material);
      for (const material of mesh.instanceMaterials ?? []) {
        collectMaterial(material);
      }
      if (mesh.geometry.skinning) {
        hasRiggedGeometry = true;
      }
      hasInstancing = true;
      instanceBytes += mesh.instanceTransforms.length * 16 * 4;
      instanceBytes += (mesh.instanceCustomData?.custom0?.length ?? 0) * 4 * 4;
      instanceBytes += (mesh.instanceCustomData?.custom1?.length ?? 0) * 4 * 4;
      instanceBytes += (mesh.instanceMaterialIndices?.length ?? 0) * 4;
    }

    let geometryBytes = 0;
    for (const geometry of uniqueGeometries) {
      geometryBytes += geometry.vertices.byteLength;
      geometryBytes += geometry.indices.byteLength;
      if (geometry.skinning) {
        geometryBytes += geometry.skinning.jointIndices.byteLength;
        geometryBytes += geometry.skinning.jointWeights.byteLength;
      }
    }

    const materialBytes = uniqueMaterials.size * 256;
    const textureBytes = uniqueTextureUrls.size * RendererEngine.ESTIMATED_TEXTURE_BYTES_PER_ASSET;
    let pipelineBytes = RendererEngine.ESTIMATED_PIPELINE_BASE_BYTES;
    if (hasInstancing) {
      pipelineBytes += RendererEngine.ESTIMATED_PIPELINE_INSTANCING_BYTES;
    }
    if (hasRiggedGeometry) {
      pipelineBytes += RendererEngine.ESTIMATED_PIPELINE_RIGGED_BYTES;
    }

    return geometryBytes + materialBytes + textureBytes + instanceBytes + pipelineBytes;
  }

}
