import type { Camera, Vec3 } from './Camera';

export type DollyControllerOptions = {
  /** World-space focal target the camera orbits around. */
  target?: Vec3;
  /** Initial distance from target. */
  distance?: number;
  /** Mouse sensitivity for orbit (radians per pixel). */
  orbitSensitivity?: number;
  /** Mouse sensitivity for truck/pedestal (world units per pixel). */
  panSensitivity?: number;
  /** Wheel sensitivity for dolly (multiplier per wheel notch). */
  dollySensitivity?: number;
  /** Lower clamp for distance. */
  minDistance?: number;
  /** Upper clamp for distance. */
  maxDistance?: number;
};

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);

/**
 * Filmic orbit + dolly + truck/pedestal controller for framing shots.
 *
 * Differs from `MouseController` in that it always tracks a focal `target`
 * and exposes truck (left/right along screen X) + pedestal (up/down along
 * screen Y) instead of strafing. Used by the USD `worldOfMetal` demo and any
 * other caller that wants film-style camera handling.
 *
 * Wire `attach(canvas)` to bind DOM listeners; call `update(camera)` once per
 * frame to apply the latest state. The controller never owns the `Camera`.
 */
export class DollyController {
  private target: Vec3;
  private distance: number;
  private yaw = 0;
  private pitch = 0;
  private readonly orbitSensitivity: number;
  private readonly panSensitivity: number;
  private readonly dollySensitivity: number;
  private readonly minDistance: number;
  private readonly maxDistance: number;

  private dragging: 'orbit' | 'pan' | null = null;
  private lastX = 0;
  private lastY = 0;

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (e.button === 0) this.dragging = 'orbit';
    else if (e.button === 2) this.dragging = 'pan';
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (this.dragging === null) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (this.dragging === 'orbit') {
      this.yaw -= dx * this.orbitSensitivity;
      this.pitch -= dy * this.orbitSensitivity;
      const limit = Math.PI / 2 - 0.001;
      if (this.pitch > limit) this.pitch = limit;
      if (this.pitch < -limit) this.pitch = -limit;
    } else {
      const scale = this.panSensitivity * this.distance;
      this.target = [
        this.target[0] - dx * scale * Math.cos(this.yaw),
        this.target[1] + dy * scale,
        this.target[2] + dx * scale * Math.sin(this.yaw),
      ];
    }
  };

  private readonly onMouseUp = (): void => { this.dragging = null; };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * this.dollySensitivity);
    this.distance *= factor;
    if (this.distance < this.minDistance) this.distance = this.minDistance;
    if (this.distance > this.maxDistance) this.distance = this.maxDistance;
  };

  private readonly onContextMenu = (e: MouseEvent): void => { e.preventDefault(); };

  constructor(options: DollyControllerOptions = {}) {
    this.target = options.target ?? [0, 0, 0];
    this.distance = options.distance ?? 5;
    this.orbitSensitivity = options.orbitSensitivity ?? 0.005;
    this.panSensitivity = options.panSensitivity ?? 0.0015;
    this.dollySensitivity = options.dollySensitivity ?? 0.001;
    this.minDistance = options.minDistance ?? 0.05;
    this.maxDistance = options.maxDistance ?? 1e6;
  }

  /** Bind input listeners to the canvas (or any HTMLElement). */
  attach(element: HTMLElement): void {
    element.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
    element.addEventListener('wheel', this.onWheel, { passive: false });
    element.addEventListener('contextmenu', this.onContextMenu);
  }

  detach(element: HTMLElement): void {
    element.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    element.removeEventListener('wheel', this.onWheel);
    element.removeEventListener('contextmenu', this.onContextMenu);
  }

  /** Position the controller so it currently frames `target` from `camera`. */
  syncFromCamera(camera: Camera): void {
    const loc = camera.getLocation();
    const offset = subtract(loc, this.target);
    this.distance = Math.max(this.minDistance, length(offset));
    this.yaw = Math.atan2(offset[0], offset[2]);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, offset[1] / this.distance)));
  }

  setTarget(target: Vec3): void {
    this.target = [target[0], target[1], target[2]];
  }

  getTarget(): Vec3 {
    return [this.target[0], this.target[1], this.target[2]];
  }

  getDistance(): number { return this.distance; }

  /** Apply the current orbit state to `camera`. Call once per frame. */
  update(camera: Camera): void {
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const offset: Vec3 = [
      this.distance * cp * sy,
      this.distance * sp,
      this.distance * cp * cy,
    ];
    const loc: Vec3 = [
      this.target[0] + offset[0],
      this.target[1] + offset[1],
      this.target[2] + offset[2],
    ];
    camera.setLocation(loc);
    camera.lookAt(this.target);
  }
}
