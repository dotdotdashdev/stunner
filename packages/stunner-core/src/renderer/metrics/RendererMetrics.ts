export type RenderPassTiming = {
  passName: string;
  cpuTimeMs: number;
};
export type FrameMetrics = {
  frameIndex: number;
  frameIntervalMs: number;
  frameTimeMs: number;
  /**
   * GPU-side wall time for the most recently completed frame, measured by
   * `device.queue.onSubmittedWorkDone()` between submit and resolve. Because
   * the promise resolves one or more frames after the work is recorded, this
   * value lags by ~1 frame and may be `0` until the first completion has
   * resolved. Use to detect GPU back-pressure even when rAF reports a steady
   * cadence (the "60 fps reported, 20 fps presented" case).
   */
  gpuFrameTimeMs: number;
  passTimings: RenderPassTiming[];
};
const DEFAULT_HISTORY_SIZE = 180;
export class RendererMetricsStore {
  private readonly maxHistory: number;
  private readonly ring: FrameMetrics[];
  private head = 0;
  private count = 0;
  constructor(maxHistory = DEFAULT_HISTORY_SIZE) {
    this.maxHistory = maxHistory;
    this.ring = new Array<FrameMetrics>(maxHistory);
  }
  addFrame(metrics: FrameMetrics): void {
    this.ring[this.head] = metrics;
    this.head = (this.head + 1) % this.maxHistory;
    if (this.count < this.maxHistory) {
      this.count += 1;
    }
  }
  latest(): FrameMetrics | null {
    if (this.count === 0) {
      return null;
    }
    const index = (this.head - 1 + this.maxHistory) % this.maxHistory;
    return this.ring[index];
  }
  averageFrameTime(lastN = 60): number {
    if (this.count === 0) {
      return 0;
    }
    const sampleSize = Math.min(lastN, this.count);
    let sum = 0;
    for (let i = 0; i < sampleSize; i += 1) {
      const index = (this.head - 1 - i + this.maxHistory * 2) % this.maxHistory;
      sum += this.ring[index].frameTimeMs;
    }
    return sum / sampleSize;
  }
  snapshot(): FrameMetrics[] {
    const result: FrameMetrics[] = [];
    const start = this.count < this.maxHistory ? 0 : this.head;
    for (let i = 0; i < this.count; i += 1) {
      result.push(this.ring[(start + i) % this.maxHistory]);
    }
    return result;
  }
}
