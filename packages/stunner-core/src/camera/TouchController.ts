import { Camera, type Vec3 } from './Camera';

export type TouchControllerOptions = {
  rotationSpeed?: number;
  zoomSpeed?: number;
  panSpeed?: number;
};

const addScaled = (base: Vec3, direction: Vec3, scale: number): Vec3 => {
  return [
    base[0] + direction[0] * scale,
    base[1] + direction[1] * scale,
    base[2] + direction[2] * scale,
  ];
};

const clampPitch = (pitch: number): number => {
  const limit = Math.PI * 0.5 - 0.001;
  return Math.max(-limit, Math.min(limit, pitch));
};

const distance = (a: Touch, b: Touch): number => {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
};

export class TouchController {
  private readonly camera: Camera;
  private readonly element: HTMLElement;
  private readonly rotationSpeed: number;
  private readonly zoomSpeed: number;
  private readonly panSpeed: number;

  private prevOneFingerX = 0;
  private prevOneFingerY = 0;
  private prevPinchDistance = 0;
  private prevPanCenterX = 0;
  private prevPanCenterY = 0;

  private prevRotationAngle = 0;

  private readonly onTouchStartBound: (event: TouchEvent) => void;
  private readonly onTouchMoveBound: (event: TouchEvent) => void;
  private readonly onTouchEndBound: (event: TouchEvent) => void;

  constructor(camera: Camera, element: HTMLElement, options: TouchControllerOptions = {}) {
    this.camera = camera;
    this.element = element;
    this.rotationSpeed = options.rotationSpeed ?? 0.004;
    this.zoomSpeed = options.zoomSpeed ?? 0.01;
    this.panSpeed = options.panSpeed ?? 0.01;

    this.onTouchStartBound = (event: TouchEvent): void => {
      this.onTouchStart(event);
    };
    this.onTouchMoveBound = (event: TouchEvent): void => {
      this.onTouchMove(event);
    };
    this.onTouchEndBound = (event: TouchEvent): void => {
      this.onTouchEnd(event);
    };

    this.element.addEventListener('touchstart', this.onTouchStartBound, { passive: false });
    this.element.addEventListener('touchmove', this.onTouchMoveBound, { passive: false });
    this.element.addEventListener('touchend', this.onTouchEndBound, { passive: false });
    this.element.addEventListener('touchcancel', this.onTouchEndBound, { passive: false });
  }

  dispose(): void {
    this.element.removeEventListener('touchstart', this.onTouchStartBound);
    this.element.removeEventListener('touchmove', this.onTouchMoveBound);
    this.element.removeEventListener('touchend', this.onTouchEndBound);
    this.element.removeEventListener('touchcancel', this.onTouchEndBound);
  }

  private onTouchStart(event: TouchEvent): void {
    if (event.touches.length === 1) {
      this.prevOneFingerX = event.touches[0].clientX;
      this.prevOneFingerY = event.touches[0].clientY;
    }

    if (event.touches.length === 2) {
      this.prevPinchDistance = distance(event.touches[0], event.touches[1]);
      this.prevPanCenterX = (event.touches[0].clientX + event.touches[1].clientX) * 0.5;
      this.prevPanCenterY = (event.touches[0].clientY + event.touches[1].clientY) * 0.5;

      // Store initial angle for rotation gesture
      const dx = event.touches[1].clientX - event.touches[0].clientX;
      const dy = event.touches[1].clientY - event.touches[0].clientY;
      this.prevRotationAngle = Math.atan2(dy, dx);
    }
  }

  private onTouchMove(event: TouchEvent): void {
    if (event.touches.length === 1) {
      event.preventDefault();
      const touch = event.touches[0];
      const deltaX = touch.clientX - this.prevOneFingerX;
      const deltaY = touch.clientY - this.prevOneFingerY;
      this.prevOneFingerX = touch.clientX;
      this.prevOneFingerY = touch.clientY;
      this.applyLookDelta(deltaX, deltaY);
      return;
    }

    if (event.touches.length === 2) {
      event.preventDefault();
      const currentDistance = distance(event.touches[0], event.touches[1]);
      const deltaDistance = currentDistance - this.prevPinchDistance;
      this.prevPinchDistance = currentDistance;
      this.applyZoom(deltaDistance * this.zoomSpeed);

      const centerX = (event.touches[0].clientX + event.touches[1].clientX) * 0.5;
      const centerY = (event.touches[0].clientY + event.touches[1].clientY) * 0.5;
      const panDeltaX = centerX - this.prevPanCenterX;
      const panDeltaY = centerY - this.prevPanCenterY;
      this.prevPanCenterX = centerX;
      this.prevPanCenterY = centerY;
      this.applyPan(panDeltaX, panDeltaY);

      // Handle rotation gesture
      const dx = event.touches[1].clientX - event.touches[0].clientX;
      const dy = event.touches[1].clientY - event.touches[0].clientY;
      const angle = Math.atan2(dy, dx);
      let rotationDelta = angle - this.prevRotationAngle;
      // Normalize to [-PI, PI]
      if (rotationDelta > Math.PI) rotationDelta -= 2 * Math.PI;
      if (rotationDelta < -Math.PI) rotationDelta += 2 * Math.PI;
      this.prevRotationAngle = angle;
      if (Math.abs(rotationDelta) > 0.0001) {
        this.applyPivotRotation(rotationDelta);
      }
    }
  }

  private onTouchEnd(event: TouchEvent): void {
    if (event.touches.length === 1) {
      this.prevOneFingerX = event.touches[0].clientX;
      this.prevOneFingerY = event.touches[0].clientY;
    }

    if (event.touches.length < 2) {
      this.prevPinchDistance = 0;
      this.prevRotationAngle = 0;
    }

    if (event.touches.length === 2) {
      this.prevPanCenterX = (event.touches[0].clientX + event.touches[1].clientX) * 0.5;
      this.prevPanCenterY = (event.touches[0].clientY + event.touches[1].clientY) * 0.5;

      // Update rotation angle for next gesture
      const dx = event.touches[1].clientX - event.touches[0].clientX;
      const dy = event.touches[1].clientY - event.touches[0].clientY;
      this.prevRotationAngle = Math.atan2(dy, dx);
    }
  }
  // Orbits the camera around a pivot point placed in front of it (at a distance
  // equal to the camera's distance from the world origin) in the XZ plane, while
  // rotating the camera's yaw by the same amount so its orientation tracks the
  // pivot. The camera's height (Y) is preserved.
  private applyPivotRotation(rotationDelta: number): void {
    const location = this.camera.getLocation();
    const forward = this.camera.forwardDir();
    const distanceFromOrigin = Math.hypot(location[0], location[1], location[2]);
    if (distanceFromOrigin < 1e-6) {
      return;
    }

    const pivotX = location[0] + forward[0] * distanceFromOrigin;
    const pivotZ = location[2] + forward[2] * distanceFromOrigin;

    const offsetX = location[0] - pivotX;
    const offsetZ = location[2] - pivotZ;
    const radius = Math.hypot(offsetX, offsetZ);
    if (radius < 1e-6) {
      return;
    }

    const angle = Math.atan2(offsetZ, offsetX) + rotationDelta;
    const newX = pivotX + Math.cos(angle) * radius;
    const newZ = pivotZ + Math.sin(angle) * radius;
    this.camera.setLocation([newX, location[1], newZ]);

    const rotation = this.camera.getRotationEuler();
    this.camera.setRotationEuler([rotation[0], rotation[1] + rotationDelta, rotation[2]]);
  }

  private applyLookDelta(deltaX: number, deltaY: number): void {
    const rotation = this.camera.getRotationEuler();
    const pitch = clampPitch(rotation[0] + deltaY * this.rotationSpeed);
    const yaw = rotation[1] - deltaX * this.rotationSpeed;
    this.camera.setRotationEuler([pitch, yaw, rotation[2]]);
  }

  private applyZoom(delta: number): void {
    const location = this.camera.getLocation();
    const forward = this.camera.forwardDir();
    const nextLocation = addScaled(location, forward, delta);
    this.camera.setLocation(nextLocation);
  }

  private applyPan(deltaX: number, deltaY: number): void {
    if (deltaX === 0 && deltaY === 0) {
      return;
    }
    const location = this.camera.getLocation();
    const right = this.camera.rightDir();
    const up = this.camera.upDir();
    // Drag content with the fingers: moving fingers right shifts the camera left
    // (so the world appears to move right). Moving fingers down shifts the camera
    // up (so the world appears to move down).
    let next = addScaled(location, right, -deltaX * this.panSpeed);
    next = addScaled(next, up, deltaY * this.panSpeed);
    this.camera.setLocation(next);
  }
}
