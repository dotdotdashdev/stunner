import { createRendererConfig, type RendererConfig } from './config/RendererConfig';
import { Camera } from '../camera/Camera';
import { RendererMetricsStore, type FrameMetrics } from './metrics/RendererMetrics';
import {
  WebGpuPostGraph,
  type WebGpuPostGraphShaderOverrides,
  type WebGpuStage,
  type WebGpuStageFailurePolicy,
} from './post/WebGpuPostGraph';
import type { RenderScene } from './mesh/SceneTypes';

export type RendererFrameHookContext = {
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
  | 'renderer-ready'
  | 'pipeline-layout-changed'
  | 'render-targets-recreated'
  | 'device-lost'
  | 'context-lost';

export type RendererInvalidationEvent = {
  reason: RendererInvalidationReason;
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
  onRendererReady?: () => void;
  onRendererInvalidated?: (event: RendererInvalidationEvent) => void;
  webGpuShaderOverrides?: WebGpuPostGraphShaderOverrides;
  frameHooks?: RendererFrameHooks;
  webGpuStages?: WebGpuStage[];
  webGpuStageFailurePolicy?: WebGpuStageFailurePolicy;
  webGpuStageCpuBudgetMs?: number;
  webGpuWarnOnExternalLayoutMismatch?: boolean;
};

export class RendererEngine {
  private static readonly RENDER_TARGET_INVALIDATION_THROTTLE_MS = 250;
  private readonly canvas: HTMLCanvasElement;
  private readonly camera: Camera;
  private config: RendererConfig;
  private gpu: GpuContext | null = null;
  private running = false;
  private animationFrameId = 0;
  private startTime = 0;
  private frameIndex = 0;
  private resizeObserver: ResizeObserver | null = null;
  private readonly metrics = new RendererMetricsStore();
  private scene: RenderScene | null = null;
  private webGpuPostGraph: WebGpuPostGraph | null = null;
  private lastRenderedTimestamp = 0;
  private readonly options: RendererEngineOptions;
  private readonly frameHooks: RendererFrameHooks;
  private lastWebGpuInitFailureReason: string | null = null;
  private invalidationGeneration = 0;
  private lastRenderTargetInvalidationTimeMs = -Infinity;
  private deviceGeneration = 0;
  /**
   * Wall time for the most recent frame whose submitted GPU work has
   * resolved. Updated asynchronously from `queue.onSubmittedWorkDone()`,
   * so the value attached to a given frame's metrics lags by ~1 frame.
   * Stays `0` until the first completion arrives.
   */
  private lastGpuFrameTimeMs = 0;
  /**
   * Generation token bumped on `dispose()` so a still-pending
   * `onSubmittedWorkDone()` resolution from an old device is ignored.
   */
  private gpuTimingGeneration = 0;
  /**
   * Timestamp of the most recent frame that was actually rendered (vs.
   * a tick that was skipped to honour the `targetFps` cap). Used so the
   * `deltaTimeMs` passed to interpolation/animation reflects the gap
   * between displayed frames, not the gap between scheduler ticks.
   */
  /**
   * `MessageChannel` port used to schedule the next frame when vsync is
   * disabled. `postMessage` queues a microtask-adjacent callback that
   * runs on the next event-loop turn, giving an "as fast as the runtime
   * will allow" cadence without throttling by `requestAnimationFrame`'s
   * vblank alignment. Created lazily on first vsync-off frame.
   */
  private uncappedScheduler: MessageChannel | null = null;
  /**
   * Token incremented on every scheduler dispatch. Each scheduled
   * callback captures the value at the time it was queued and aborts if
   * the token has since advanced (e.g. dispose, vsync mode change). This
   * prevents two parallel loops when the user toggles vsync mid-flight.
   */
  private scheduleGeneration = 0;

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
    if (this.webGpuPostGraph) {
      this.webGpuPostGraph.applyLodConfig(config.performance.lod);
    }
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
    if (this.webGpuPostGraph) {
      return this.webGpuPostGraph.getDynamicGpuMemoryUsageBytes();
    }
    return null;
  }
  /**
   * Compressed texture families the active GPUDevice exposes. Returns
   * `null` until the renderer has booted (`start()` has resolved). Used
   * by the HUD to populate the "device supports …" hint next to the
   * texture-compression toggles.
   */
  getSupportedCompressedTextureFamilies(): readonly import('./config/RendererConfig').CompressedTextureFamily[] | null {
    if (this.webGpuPostGraph) {
      return this.webGpuPostGraph.getSupportedCompressedTextureFamilies();
    }
    return null;
  }
  async start(): Promise<void> {
    if (this.running && this.gpu) {
      return;
    }
    const wasReady = this.gpu !== null;
    const initialized = await this.initializeWebGpu();
    if (!initialized || !this.gpu) {
      const reason = this.lastWebGpuInitFailureReason ?? 'Unknown WebGPU initialization failure.';
      console.error(`[RendererEngine] WebGPU backend startup failed: ${reason}`);
      throw new Error(`WebGPU is not supported in this environment. ${reason}`);
    }

    if (!wasReady) {
      this.options.onRendererReady?.();
      this.emitRendererInvalidation('renderer-ready', true, 'Renderer initialized.');
    }

    console.info(
      `[RendererEngine] Started with WebGPU (${this.canvas.width}x${this.canvas.height}).`,
    );

    this.running = true;
    this.startTime = performance.now();
    this.lastRenderedTimestamp = this.startTime;
    this.frameIndex = 0;
    this.observeResize();
    this.resize();
    if (this.gpu) {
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
          lod: this.config.performance.lod,
        },
      );
      this.webGpuPostGraph.resize(this.canvas.width, this.canvas.height);
      if (this.scene) {
        this.webGpuPostGraph.setScene(this.scene);
      }
    }
    this.scheduleNextFrame();
  }
  dispose(): void {
    this.running = false;
    if (this.animationFrameId !== 0) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = 0;
    }
    // Bump scheduler generation so any in-flight MessageChannel callback
    // queued for an uncapped frame is dropped instead of running against
    // a disposed engine.
    this.scheduleGeneration += 1;
    if (this.uncappedScheduler) {
      this.uncappedScheduler.port1.onmessage = null;
      this.uncappedScheduler.port1.close();
      this.uncappedScheduler.port2.close();
      this.uncappedScheduler = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    // Bump the device generation so any in-flight device.lost promise
    // captured against the previous device is ignored when it resolves.
    this.deviceGeneration += 1;
    // Also invalidate any pending onSubmittedWorkDone() probes from the
    // old device so they cannot back-write into `lastGpuFrameTimeMs` after
    // disposal.
    this.gpuTimingGeneration += 1;
    this.lastGpuFrameTimeMs = 0;
    this.gpu = null;
    this.webGpuPostGraph?.dispose();
    this.webGpuPostGraph = null;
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
    // simulations (e.g. fluid field at 2048\u00b2 needs ~134 MB per binding).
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
      // replaced. Without this guard the closure pins `this` and emits 
      // invalidations against a stale device.
      if (this.deviceGeneration !== deviceGenerationAtCreate) {
        return;
      }
      console.warn('[RendererEngine] GPU device lost:', info.message);
      if (this.gpu?.device === device) {
        this.emitRendererInvalidation('device-lost', true, info.message);
      }
    });
    this.gpu = { device, context, format };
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
    if (this.webGpuPostGraph) {
      this.webGpuPostGraph.resize(width, height);
    }
    if (!this.gpu) {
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
      false,
      `Renderer targets resized to ${width}x${height}.`,
    );
  }
  private readonly loop = (timestamp: number): void => {
    if (!this.running) {
      return;
    }
    // Honour the targetFps cap by skipping any tick that fires sooner
    // than the configured frame interval. This is what makes a 30 fps
    // cap actually run at 30 fps on a 144 Hz display: the rAF tick still
    // arrives every ~6.94 ms, but only every 4th-5th tick crosses the
    // 33.3 ms threshold and is allowed to record/render. Skipped ticks
    // reschedule themselves and contribute their elapsed time to the
    // next render's `deltaTimeMs`, so animation, camera easing, and
    // simulation step in proportion to the rendered cadence rather than
    // the scheduler cadence.
    const performanceCfg = this.config.performance;
    const targetFps = performanceCfg
      ? Math.max(1, Math.min(240, performanceCfg.targetFps))
      : 240;
    // Subtract a half-millisecond tolerance so a tick that lands a hair
    // before the budget edge is still allowed through; otherwise a 60
    // fps cap on a 60 Hz display would drop every other frame from rAF
    // jitter alone.
    const targetIntervalMs = 1000 / targetFps - 0.5;
    const sinceLastRender = timestamp - this.lastRenderedTimestamp;
    if (sinceLastRender < targetIntervalMs) {
      this.scheduleNextFrame();
      return;
    }
    const frameStart = performance.now();
    const deltaTimeMs = Math.max(0, sinceLastRender);
    this.lastRenderedTimestamp = timestamp;
    const elapsedSeconds = (timestamp - this.startTime) / 1000;
    // Advance camera display\u2192target interpolation exactly once per frame
    // using the rAF-paced delta. Without this the camera would self-tick
    // off `performance.now()` on every read, sampling wall-clock at the
    // (variable) moment getters are called within a frame's JS work \u2014
    // producing visibly uneven motion steps even when rAF intervals are
    // steady (the classic "60 fps reported, looks like 20 fps" stutter).
    this.camera.advanceInterpolation(deltaTimeMs / 1000);
    const cameraLoc = this.camera.getDisplayLocation();
    const hookContext: RendererFrameHookContext = {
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
    // Issue a GPU-completion probe for the work just submitted by drawFrame.
    // Resolution arrives one or more frames later; we stash the latest result
    // in `lastGpuFrameTimeMs` so subsequent frames can read it. This is the
    // only signal that survives GPU back-pressure: when CPU returns quickly
    // but the queued work is several vsyncs deep, `gpuFrameTimeMs` grows
    // while `frameIntervalMs` (rAF) stays at the display refresh rate.
    const device = this.gpu?.device;
    if (device) {
      const submitTime = performance.now();
      const generationAtSubmit = this.gpuTimingGeneration;
      device.queue.onSubmittedWorkDone().then(
        () => {
          if (this.gpuTimingGeneration !== generationAtSubmit) {
            return;
          }
          this.lastGpuFrameTimeMs = performance.now() - submitTime;
        },
        () => {
          // Swallow rejection (device lost / disposed); a fresh probe will
          // be issued on the next frame after recovery.
        },
      );
    }
    this.metrics.addFrame({
      frameIndex: this.frameIndex,
      frameIntervalMs: deltaTimeMs,
      frameTimeMs,
      gpuFrameTimeMs: this.lastGpuFrameTimeMs,
      passTimings,
    });
    this.invokeAfterFrameHook(hookContext, passTimings, frameTimeMs);
    this.frameIndex += 1;
    this.scheduleNextFrame();
  };

  /**
   * Schedule the next call to `loop`. Honours the live `vsync` config:
   * `requestAnimationFrame` when on (frames aligned to the display's
   * vblank), a `MessageChannel` microtask hop when off (frames as fast
   * as the runtime will allow, capped only by `targetFps`).
   *
   * The scheduler picks up config changes immediately \u2014 flipping vsync
   * on the next frame swaps the dispatch path. A generation token guards
   * against the previous scheduler still firing into the new mode and
   * producing two concurrent loops.
   */
  private scheduleNextFrame(): void {
    if (!this.running) {
      return;
    }
    this.scheduleGeneration += 1;
    const generationAtSchedule = this.scheduleGeneration;
    const useVsync = this.config.performance ? this.config.performance.vsync : true;
    if (useVsync) {
      this.animationFrameId = requestAnimationFrame((timestamp) => {
        if (this.scheduleGeneration !== generationAtSchedule) return;
        this.loop(timestamp);
      });
      return;
    }
    if (!this.uncappedScheduler) {
      this.uncappedScheduler = new MessageChannel();
    }
    const channel = this.uncappedScheduler;
    channel.port1.onmessage = () => {
      if (this.scheduleGeneration !== generationAtSchedule) return;
      this.loop(performance.now());
    };
    channel.port2.postMessage(null);
  }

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
    if (this.webGpuPostGraph) {
      return this.webGpuPostGraph.render(this.config, timeSeconds, deltaTimeMs, this.frameIndex);
    }
    return [];
  }

  private emitRendererInvalidation(
    reason: RendererInvalidationReason,
    requiresSceneReinit: boolean,
    detail?: string,
  ): void {
    this.invalidationGeneration += 1;
    this.options.onRendererInvalidated?.({
      reason,
      generation: this.invalidationGeneration,
      requiresSceneReinit,
      detail,
    });
  }

}

