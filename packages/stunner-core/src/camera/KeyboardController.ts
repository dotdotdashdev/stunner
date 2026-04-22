import { Camera, type Vec3 } from './Camera';

export type KeyboardControllerOptions = {
  moveSpeed?: number;
  lookSpeed?: number;
  /**
   * Multiplier applied to both translation step and look-rate when Shift
   * is held alongside any movement or arrow key. Defaults to `0.1`, so
   * Shift + W creeps the camera at a tenth of the normal pace \u2014 useful
   * for fine framing without retuning the base `moveSpeed`. Shift was
   * chosen over Ctrl because several Ctrl combos (e.g. `Ctrl+W` close
   * tab, `Ctrl+S` save) are non-cancelable in most browsers.
   */
  precisionModifierScale?: number;
};

const WORLD_UP: Vec3 = [0, 1, 0];

const clampPitch = (pitch: number): number => {
  const limit = Math.PI * 0.5 - 0.001;
  return Math.max(-limit, Math.min(limit, pitch));
};

const addScaled = (base: Vec3, direction: Vec3, scale: number): Vec3 => {
  return [
    base[0] + direction[0] * scale,
    base[1] + direction[1] * scale,
    base[2] + direction[2] * scale,
  ];
};

export class KeyboardController {
  private readonly camera: Camera;
  private readonly moveSpeed: number;
  private readonly lookSpeed: number;
  private readonly precisionModifierScale: number;

  private rafId = 0;
  private lastTimeMs = 0;
  private activeKeys = new Set<string>();

  private readonly onKeyDownBound: (event: KeyboardEvent) => void;
  private readonly onKeyUpBound: (event: KeyboardEvent) => void;
  private readonly onWindowBlurBound: () => void;

  constructor(camera: Camera, options: KeyboardControllerOptions = {}) {
    this.camera = camera;
    this.moveSpeed = options.moveSpeed ?? 8;
    this.lookSpeed = options.lookSpeed ?? 1.8;
    this.precisionModifierScale = options.precisionModifierScale ?? 0.1;

    this.onKeyDownBound = (event: KeyboardEvent): void => {
      this.onKeyDown(event);
    };
    this.onKeyUpBound = (event: KeyboardEvent): void => {
      this.onKeyUp(event);
    };
    this.onWindowBlurBound = (): void => {
      this.activeKeys.clear();
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onWindowBlurBound);

    this.lastTimeMs = performance.now();
    this.rafId = requestAnimationFrame((timeMs) => {
      this.tick(timeMs);
    });
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    this.activeKeys.clear();
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.key === ' ' || event.code === 'Space') {
      event.preventDefault();
    }
    // Suppress browser shortcuts (page-scroll on Space, find-on-page on
    // Ctrl+F, quick-find on Shift+/, etc.) when the key is one we drive
    // the camera with. Some ctrl-combos (Ctrl+W close tab, Ctrl+S save)
    // are non-cancelable in most browsers \u2014 we only consume Ctrl when
    // it is paired with Space (vertical descent), which is cancelable.
    if ((event.shiftKey || event.ctrlKey) && this.isCameraKey(event)) {
      event.preventDefault();
    }
    this.activeKeys.add(event.key);
    this.activeKeys.add(event.code);
  }

  private isCameraKey(event: KeyboardEvent): boolean {
    const key = event.key;
    if (key === ' ' || event.code === 'Space') return true;
    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') return true;
    const lower = key.length === 1 ? key.toLowerCase() : '';
    return lower === 'w' || lower === 'a' || lower === 's' || lower === 'd';
  }

  private onKeyUp(event: KeyboardEvent): void {
    this.activeKeys.delete(event.key);
    this.activeKeys.delete(event.code);
  }

  private tick(timeMs: number): void {
    const deltaSeconds = Math.min(0.1, Math.max(0, (timeMs - this.lastTimeMs) / 1000));
    this.lastTimeMs = timeMs;

    this.updateLook(deltaSeconds);
    this.updateMovement(deltaSeconds);

    this.rafId = requestAnimationFrame((nextTimeMs) => {
      this.tick(nextTimeMs);
    });
  }

  private updateMovement(deltaSeconds: number): void {
    let moveForward = 0;
    let moveRight = 0;
    let moveUp = 0;

    if (this.activeKeys.has('w') || this.activeKeys.has('W')) {
      moveForward += 1;
    }
    if (this.activeKeys.has('s') || this.activeKeys.has('S')) {
      moveForward -= 1;
    }
    if (this.activeKeys.has('d') || this.activeKeys.has('D')) {
      moveRight += 1;
    }
    if (this.activeKeys.has('a') || this.activeKeys.has('A')) {
      moveRight -= 1;
    }

    const spaceHeld = this.activeKeys.has(' ') || this.activeKeys.has('Space');
    const ctrlHeld =
      this.activeKeys.has('Control') ||
      this.activeKeys.has('ControlLeft') ||
      this.activeKeys.has('ControlRight');
    if (spaceHeld) {
      moveUp += ctrlHeld ? -1 : 1;
    }

    if (moveForward === 0 && moveRight === 0 && moveUp === 0) {
      return;
    }

    const shiftHeld =
      this.activeKeys.has('Shift') ||
      this.activeKeys.has('ShiftLeft') ||
      this.activeKeys.has('ShiftRight');
    const speedScale = shiftHeld ? this.precisionModifierScale : 1;

    const location = this.camera.getLocation();
    const forward = this.camera.forwardDir();
    const right = this.camera.rightDir();

    const step = this.moveSpeed * deltaSeconds * speedScale;
    let next = addScaled(location, forward, moveForward * step);
    next = addScaled(next, right, moveRight * step);
    next = addScaled(next, WORLD_UP, moveUp * step);
    this.camera.setLocation(next);
  }

  private updateLook(deltaSeconds: number): void {
    let lookYaw = 0;
    let lookPitch = 0;

    if (this.activeKeys.has('ArrowLeft')) {
      lookYaw -= 1;
    }
    if (this.activeKeys.has('ArrowRight')) {
      lookYaw += 1;
    }
    if (this.activeKeys.has('ArrowUp')) {
      lookPitch += 1;
    }
    if (this.activeKeys.has('ArrowDown')) {
      lookPitch -= 1;
    }

    if (lookYaw === 0 && lookPitch === 0) {
      return;
    }

    const shiftHeld =
      this.activeKeys.has('Shift') ||
      this.activeKeys.has('ShiftLeft') ||
      this.activeKeys.has('ShiftRight');
    const speedScale = shiftHeld ? this.precisionModifierScale : 1;

    const rotation = this.camera.getRotationEuler();
    const deltaLook = this.lookSpeed * deltaSeconds * speedScale;
    const pitch = clampPitch(rotation[0] + lookPitch * deltaLook);
    const yaw = rotation[1] + lookYaw * deltaLook;
    this.camera.setRotationEuler([pitch, yaw, rotation[2]]);
  }
}
