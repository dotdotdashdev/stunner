import type { Camera } from '@dotdotdash/stunner-core/camera/Camera';
import type { WebGpuStage } from '@dotdotdash/stunner-core/renderer/post/WebGpuPostGraph';
import { loadSogFromUrl, type GSplatLoadResult } from './sog/SogLoader';
import { createGSplatWebGpuStage, type GSplatWebGpuStage } from './renderer/GSplatRenderer';

export class GSplatObject {
  private readonly loadResult: GSplatLoadResult;
  private readonly stage: GSplatWebGpuStage;

  private constructor(loadResult: GSplatLoadResult, stage: GSplatWebGpuStage) {
    this.loadResult = loadResult;
    this.stage = stage;
  }

  static async fromSogUrl(url: string, device: GPUDevice, camera: Camera): Promise<GSplatObject> {
    const loadResult = await loadSogFromUrl(url, device);
    return new GSplatObject(loadResult, createGSplatWebGpuStage(loadResult, { camera, name: 'gsplat-stage' }));
  }

  get webGpuStage(): WebGpuStage {
    return this.stage;
  }

  get bounds() {
    return this.loadResult.bounds;
  }

  dispose(): void {
    // The stage owns and tears down `loadResult`'s textures/buffers as part
    // of its own disposal (see `createGSplatWebGpuStage`), so this must not
    // also destroy them directly -- doing so would double-destroy the same
    // GPUBuffer/GPUTexture objects.
    this.stage.dispose();
  }
}
