import type { Camera } from '../../camera/Camera';
import type { RendererConfig } from '../config/RendererConfig';
import type { RenderPassTimingResult } from '../graph/RenderGraphTypes';
import type { RenderScene } from '../mesh/SceneTypes';
import { WebGl2ResourceManager } from './WebGl2ResourceManager';

const DEFAULT_UPPER_SKY: [number, number, number] = [0.12, 0.18, 0.28];

const WEBGL2_DEBUG_COLORS: Record<string, [number, number, number]> = {
  'gbuffer-albedo': [0.62, 0.18, 0.18],
  'gbuffer-normals': [0.18, 0.42, 0.62],
  'gbuffer-depth': [0.26, 0.26, 0.26],
  'deferred-lighting': [0.56, 0.46, 0.2],
  'emissive-buffer': [0.52, 0.22, 0.52],
};

export class WebGl2DeferredPipeline {
  private readonly gl: WebGL2RenderingContext;
  private readonly camera: Camera;
  private readonly resources: WebGl2ResourceManager;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext, camera: Camera) {
    this.gl = gl;
    this.camera = camera;
    this.resources = new WebGl2ResourceManager(gl);
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    void this.camera;
  }

  render(scene: RenderScene | null, config: RendererConfig): RenderPassTimingResult[] {
    void scene;
    const timings: RenderPassTimingResult[] = [];
    const clearStart = performance.now();

    const debugColor = WEBGL2_DEBUG_COLORS[config.clustered.debugView];
    const clearColor = debugColor ?? config.environment.skyColorAboveHorizon ?? DEFAULT_UPPER_SKY;
    this.gl.viewport(0, 0, this.width, this.height);
    this.gl.disable(this.gl.DEPTH_TEST);
    this.gl.depthMask(false);
    this.gl.disable(this.gl.BLEND);
    this.gl.clearColor(clearColor[0], clearColor[1], clearColor[2], 1);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT);

    timings.push({
      passName: 'webgl2-clear',
      cpuTimeMs: performance.now() - clearStart,
    });

    const capabilities = this.resources.getCapabilities();
    if (!capabilities.colorBufferFloatSupported) {
      console.warn('[WebGl2DeferredPipeline] EXT_color_buffer_float unavailable. Deferred quality will be reduced.');
    }
    return timings;
  }

  dispose(): void {
    this.resources.dispose();
  }
}
