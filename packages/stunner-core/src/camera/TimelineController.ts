import type { Camera, Vec3 } from './Camera';

export type CameraPose = {
  location: Vec3;
  rotationEuler: Vec3;
  fovYRadians?: number;
};

export type TimelineKeyframe = {
  time: number;
  pose: CameraPose;
};

export type TimelineInterpolation = 'held' | 'linear';

export type TimelineControllerOptions = {
  /** When true, time wraps around to `keyframes[0].time` after the last frame. */
  loop?: boolean;
  /** Default `'linear'`. */
  interpolation?: TimelineInterpolation;
  /** Initial play state. Default `false`. */
  playing?: boolean;
};

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const lerpVec3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

/**
 * Drives a `Camera` from a list of `(time, pose)` keyframes. Used to play back
 * USD `UsdGeomCamera` xformOp animations, but generic enough for any
 * keyframed playback.
 *
 * Keyframes must be sorted by `time` ascending; the controller does not sort.
 * Times are in seconds; callers can map USD `timeCodes / timeCodesPerSecond`
 * before passing them in.
 */
export class TimelineController {
  private readonly keyframes: ReadonlyArray<TimelineKeyframe>;
  private readonly loop: boolean;
  private readonly interpolation: TimelineInterpolation;
  private playing: boolean;
  private currentTime: number;

  constructor(keyframes: TimelineKeyframe[], options: TimelineControllerOptions = {}) {
    if (keyframes.length === 0) {
      throw new Error('TimelineController requires at least one keyframe.');
    }
    this.keyframes = keyframes.slice();
    this.loop = options.loop ?? false;
    this.interpolation = options.interpolation ?? 'linear';
    this.playing = options.playing ?? false;
    this.currentTime = keyframes[0]!.time;
  }

  play(): void { this.playing = true; }
  pause(): void { this.playing = false; }
  isPlaying(): boolean { return this.playing; }

  /** Advance time by `dtSeconds` and apply the resulting pose to `camera`. */
  update(dtSeconds: number, camera: Camera): void {
    if (this.playing) {
      this.currentTime += dtSeconds;
      const last = this.keyframes[this.keyframes.length - 1]!.time;
      const first = this.keyframes[0]!.time;
      if (this.currentTime > last) {
        this.currentTime = this.loop ? first + ((this.currentTime - first) % (last - first)) : last;
      }
    }
    this.applyAt(this.currentTime, camera);
  }

  /** Jump to a specific time and apply it to `camera` immediately. */
  seek(timeSeconds: number, camera: Camera): void {
    this.currentTime = timeSeconds;
    this.applyAt(timeSeconds, camera);
  }

  getCurrentTime(): number { return this.currentTime; }

  getDuration(): number {
    const last = this.keyframes[this.keyframes.length - 1]!.time;
    const first = this.keyframes[0]!.time;
    return last - first;
  }

  private applyAt(time: number, camera: Camera): void {
    const pose = this.sample(time);
    camera.setLocation(pose.location);
    camera.setRotationEuler(pose.rotationEuler);
    if (pose.fovYRadians !== undefined) camera.setFovYRadians(pose.fovYRadians);
  }

  private sample(time: number): CameraPose {
    const kf = this.keyframes;
    if (time <= kf[0]!.time) return kf[0]!.pose;
    if (time >= kf[kf.length - 1]!.time) return kf[kf.length - 1]!.pose;
    // Linear scan; keyframe counts in practice are small.
    let i = 0;
    while (i < kf.length - 1 && kf[i + 1]!.time <= time) i += 1;
    const a = kf[i]!;
    const b = kf[i + 1]!;
    if (this.interpolation === 'held') return a.pose;
    const t = (time - a.time) / (b.time - a.time);
    return {
      location: lerpVec3(a.pose.location, b.pose.location, t),
      rotationEuler: lerpVec3(a.pose.rotationEuler, b.pose.rotationEuler, t),
      fovYRadians: a.pose.fovYRadians !== undefined && b.pose.fovYRadians !== undefined
        ? lerp(a.pose.fovYRadians, b.pose.fovYRadians, t)
        : a.pose.fovYRadians ?? b.pose.fovYRadians,
    };
  }
}
