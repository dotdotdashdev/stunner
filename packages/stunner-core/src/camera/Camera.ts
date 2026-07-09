import type { Ray3 } from '../math/Ray';
import { add, cross, dot, normalize, scale, subtract, type Vec3 } from '../math/Vector';
import { multiplyMat4, transformPointMat4 } from '../math/Matrix';

export type { Vec3 } from '../math/Vector';

/**
 * Optional physical-camera metadata. Stunner's existing image pipeline does
 * not yet read these fields directly; loaders (e.g. USD `UsdGeomCamera`) and
 * post-processing stages (DOF, exposure) may consult them when present.
 */
export type CameraPhysicalAperture = {
  focalLengthMm?: number;
  sensorWidthMm?: number;
  fStop?: number;
  focusDistance?: number;
  /** Shutter angle in degrees (informational; e.g. 180 = 1/(2*fps)). */
  shutterAngle?: number;
  /** Exposure compensation in stops. */
  exposure?: number;
};

export type CameraProjection = 'perspective' | 'orthographic';

export type CameraOptions = {
  location?: Vec3;
  rotationEuler?: Vec3;
  fovYRadians?: number;
  aspectRatio?: number;
  near?: number;
  far?: number;
  /** Default `'perspective'`. */
  projection?: CameraProjection;
  /** Vertical world-space height covered by the orthographic frustum. */
  orthoHeight?: number;
  physicalAperture?: CameraPhysicalAperture;
  /**
   * Per-frame easing factor used when the displayed location chases its
   * target value. `1` snaps instantly; `0.333` (the default) reaches ~33% of
   * the remaining gap each 1/60 s using the frame-rate-independent formula
   * `\u03b1 = 1 - (1 - speed)^(dt * 60)`. Allowed range: `0.001 \u2026 1`.
   */
  positionInterpolationSpeed?: number;
  /**
   * Per-frame easing factor used when the displayed rotation and vertical
   * FOV (the camera's "facing" state) chase their target values. Same
   * formula and range as `positionInterpolationSpeed`, tracked independently
   * so a camera can, e.g., snap its position while easing its look direction.
   */
  forwardInterpolationSpeed?: number;
  /**
   * Maximum remaining world-space distance before the displayed location snaps
   * to the target. `0` disables the threshold.
   */
  positionInterpolationDistanceThreshold?: number;
  /**
   * Maximum remaining difference before the displayed forward state (rotation
   * + FOV) snaps to the target. `0` disables the threshold.
   */
  forwardInterpolationDistanceThreshold?: number;
};

/** Default per-frame interpolation factor (1 = snap, 0.001 = very slow). */
export const DEFAULT_CAMERA_INTERPOLATION_SPEED = 0.333;
export const DEFAULT_CAMERA_INTERPOLATION_DISTANCE_THRESHOLD = 0;
const MIN_INTERPOLATION_SPEED = 0.001;
const MAX_INTERPOLATION_SPEED = 1;
const MAX_INTERPOLATION_DISTANCE_THRESHOLD = 1;

const EPSILON = 1e-6;
const SETTLE_EPSILON = 1e-5;
const REFERENCE_FRAME_HZ = 60;

const clampInterpolationSpeed = (value: number): number => {
  if (!Number.isFinite(value)) return DEFAULT_CAMERA_INTERPOLATION_SPEED;
  return Math.max(MIN_INTERPOLATION_SPEED, Math.min(MAX_INTERPOLATION_SPEED, value));
};

const clampInterpolationDistanceThreshold = (value: number): number => {
  if (!Number.isFinite(value)) return DEFAULT_CAMERA_INTERPOLATION_DISTANCE_THRESHOLD;
  return Math.max(0, Math.min(MAX_INTERPOLATION_DISTANCE_THRESHOLD, value));
};

const clampMagnitude = (value: number): number => {
  if (Math.abs(value) < EPSILON) {
    return 0;
  }
  return value;
};

const setPerspectiveWebGpu = (
  out: Float32Array,
  fovYRadians: number,
  aspectRatio: number,
  near: number,
  far: number,
): void => {
  const f = 1 / Math.tan(fovYRadians * 0.5);

  out[0] = f / aspectRatio;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;

  out[4] = 0;
  out[5] = f;
  out[6] = 0;
  out[7] = 0;

  out[8] = 0;
  out[9] = 0;
  out[10] = far / (near - far);
  out[11] = -1;

  out[12] = 0;
  out[13] = 0;
  out[14] = (far * near) / (near - far);
  out[15] = 0;
};

/**
 * Build a column-major orthographic projection matching WebGPU's NDC depth
 * convention (z in [0, 1]).
 */
const setOrthographicWebGpu = (
  out: Float32Array,
  width: number,
  height: number,
  near: number,
  far: number,
): void => {
  for (let i = 0; i < 16; i += 1) out[i] = 0;
  out[0] = 2 / width;
  out[5] = 2 / height;
  out[10] = 1 / (near - far);
  out[14] = near / (near - far);
  out[15] = 1;
};

export class Camera {
  // Target values: what callers/controllers read and write. The "logical"
  // pose the camera is heading toward.
  private location: Vec3;
  private rotationEuler: Vec3;
  private fovYRadians: number;

  // Displayed values: what the view / projection matrices actually use.
  // Each frame they ease toward the target according to
  // `positionInterpolationSpeed` (location) or `forwardInterpolationSpeed`
  // (rotation + FOV). Equal to target on construction so first-frame
  // matrices are exact.
  private displayLocation: Vec3;
  private displayRotationEuler: Vec3;
  private displayFovYRadians: number;

  private positionInterpolationSpeed: number;
  private forwardInterpolationSpeed: number;
  private positionInterpolationDistanceThreshold: number;
  private forwardInterpolationDistanceThreshold: number;
  private lastAdvanceMs: number | null = null;
  // When true, interpolation is being advanced by an external driver
  // (typically the renderer at the top of each frame using the rAF
  // timestamp). In that mode the implicit `tickIfNeeded` performed on
  // every read becomes a no-op so reads can't double-step the easing
  // and so the per-frame dt matches the display vblank cadence rather
  // than wall-clock time sampled at unpredictable points within a
  // frame's JS work.
  private externallyDriven = false;

  private aspectRatio: number;
  private near: number;
  private far: number;
  private projection: CameraProjection;
  private orthoHeight: number;
  private physicalAperture: CameraPhysicalAperture | undefined;

  private readonly viewMatrix = new Float32Array(16);
  private readonly projectionMatrix = new Float32Array(16);
  private readonly viewProjectionMatrix = new Float32Array(16);

  private viewDirty = true;
  private projectionDirty = true;
  private viewProjectionDirty = true;

  constructor(options: CameraOptions = {}) {
    this.location = options.location ?? [0, 0, 3];
    this.rotationEuler = options.rotationEuler ?? [0, 0, 0];
    this.fovYRadians = options.fovYRadians ?? Math.PI / 3;
    this.displayLocation = [this.location[0], this.location[1], this.location[2]];
    this.displayRotationEuler = [
      this.rotationEuler[0],
      this.rotationEuler[1],
      this.rotationEuler[2],
    ];
    this.displayFovYRadians = this.fovYRadians;
    this.positionInterpolationSpeed = clampInterpolationSpeed(
      options.positionInterpolationSpeed ?? DEFAULT_CAMERA_INTERPOLATION_SPEED,
    );
    this.forwardInterpolationSpeed = clampInterpolationSpeed(
      options.forwardInterpolationSpeed ?? DEFAULT_CAMERA_INTERPOLATION_SPEED,
    );
    this.positionInterpolationDistanceThreshold = clampInterpolationDistanceThreshold(
      options.positionInterpolationDistanceThreshold ?? DEFAULT_CAMERA_INTERPOLATION_DISTANCE_THRESHOLD,
    );
    this.forwardInterpolationDistanceThreshold = clampInterpolationDistanceThreshold(
      options.forwardInterpolationDistanceThreshold ?? DEFAULT_CAMERA_INTERPOLATION_DISTANCE_THRESHOLD,
    );

    this.aspectRatio = options.aspectRatio ?? 1;
    this.near = options.near ?? 0.1;
    this.far = options.far ?? 1000;
    this.projection = options.projection ?? 'perspective';
    this.orthoHeight = options.orthoHeight ?? 2;
    this.physicalAperture = options.physicalAperture;

    this.validateProjection();
  }

  setLocation(location: Vec3): void {
    this.location = [location[0], location[1], location[2]];
    if (this.positionInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
      this.snapDisplayLocationToTarget();
    }
    this.markViewDirty();
  }

  setRotationEuler(rotationEuler: Vec3): void {
    this.rotationEuler = [rotationEuler[0], rotationEuler[1], rotationEuler[2]];
    if (this.forwardInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
      this.snapDisplayForwardToTarget();
    }
    this.markViewDirty();
  }

  setFovYRadians(fovYRadians: number): void {
    if (!Number.isFinite(fovYRadians) || fovYRadians <= 0 || fovYRadians >= Math.PI) {
      throw new Error('Camera fovYRadians must be finite and between 0 and PI radians.');
    }
    this.fovYRadians = fovYRadians;
    if (this.forwardInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
      this.snapDisplayForwardToTarget();
    }
    this.markProjectionDirty();
  }

  setFovYDegrees(fovYDegrees: number): void {
    this.setFovYRadians((fovYDegrees * Math.PI) / 180);
  }

  setAspectRatio(aspectRatio: number): void {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
      throw new Error('Camera aspectRatio must be a finite positive number.');
    }
    this.aspectRatio = aspectRatio;
    this.markProjectionDirty();
  }

  setNearFar(near: number, far: number): void {
    this.near = near;
    this.far = far;
    this.validateProjection();
    this.markProjectionDirty();
  }

  lookAt(target: Vec3, up: Vec3 = [0, 1, 0]): void {
    const forward = normalize(subtract(target, this.location));
    if (Math.hypot(forward[0], forward[1], forward[2]) < EPSILON) {
      return;
    }

    const yaw = Math.atan2(forward[0], -forward[2]);
    const pitch = Math.asin(Math.max(-1, Math.min(1, forward[1])));

    // Preserve roll by default to avoid surprise camera banking resets.
    const roll = this.rotationEuler[2];

    // Stabilize pitch near poles using the provided up vector when possible.
    const right = normalize(cross(forward, up));
    if (Math.hypot(right[0], right[1], right[2]) < EPSILON) {
      this.rotationEuler = [pitch, yaw, roll];
      if (this.forwardInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
        this.snapDisplayForwardToTarget();
      }
      this.markViewDirty();
      return;
    }

    this.rotationEuler = [pitch, yaw, roll];
    if (this.forwardInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
      this.snapDisplayForwardToTarget();
    }
    this.markViewDirty();
  }

  /**
   * Per-frame interpolation factor for the camera's location. `1` snaps;
   * the default `0.333` reaches about a third of the remaining distance
   * each 1/60 s.
   */
  setPositionInterpolationSpeed(speed: number): void {
    this.positionInterpolationSpeed = clampInterpolationSpeed(speed);
    if (this.positionInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
      this.snapDisplayLocationToTarget();
    }
  }

  getPositionInterpolationSpeed(): number {
    return this.positionInterpolationSpeed;
  }

  /**
   * Per-frame interpolation factor for the camera's rotation and vertical
   * FOV (its "facing" state). Same semantics as
   * `setPositionInterpolationSpeed`, tracked independently.
   */
  setForwardInterpolationSpeed(speed: number): void {
    this.forwardInterpolationSpeed = clampInterpolationSpeed(speed);
    if (this.forwardInterpolationSpeed >= MAX_INTERPOLATION_SPEED) {
      this.snapDisplayForwardToTarget();
    }
  }

  getForwardInterpolationSpeed(): number {
    return this.forwardInterpolationSpeed;
  }

  setPositionInterpolationDistanceThreshold(distance: number): void {
    this.positionInterpolationDistanceThreshold = clampInterpolationDistanceThreshold(distance);
  }

  getPositionInterpolationDistanceThreshold(): number {
    return this.positionInterpolationDistanceThreshold;
  }

  setForwardInterpolationDistanceThreshold(distance: number): void {
    this.forwardInterpolationDistanceThreshold = clampInterpolationDistanceThreshold(distance);
  }

  getForwardInterpolationDistanceThreshold(): number {
    return this.forwardInterpolationDistanceThreshold;
  }

  /**
   * Discard any in-flight interpolation and jump the displayed pose to the
   * current target. Useful for scene reloads, teleports, or settings imports
   * that should not "fly" the camera.
   */
  snapToTarget(): void {
    this.snapDisplayToTarget();
  }

  /**
   * Advance the display→target easing by an externally-supplied frame
   * delta. The renderer should call this once per frame at the top of
   * its `requestAnimationFrame` callback, passing the rAF-paced delta
   * (`(timestamp - lastTimestamp) / 1000`). Once any caller has used
   * this entrypoint the camera switches to externally-driven mode and
   * stops sampling `performance.now()` on read — motion is then paced
   * exactly to the renderer's vblank cadence instead of to the
   * wall-clock moment each getter happened to be invoked, which is
   * what produces apparent stutter (uneven step sizes) at otherwise
   * steady frame rates.
   */
  advanceInterpolation(deltaSeconds: number): void {
    this.externallyDriven = true;
    this.lastAdvanceMs = null;
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    this.applyInterpolationStep(deltaSeconds);
  }

  getLocation(): Vec3 {
    return [this.location[0], this.location[1], this.location[2]];
  }

  getRotationEuler(): Vec3 {
    return [this.rotationEuler[0], this.rotationEuler[1], this.rotationEuler[2]];
  }

  getFovYRadians(): number {
    return this.fovYRadians;
  }

  getAspectRatio(): number {
    return this.aspectRatio;
  }

  getNear(): number {
    return this.near;
  }

  getFar(): number {
    return this.far;
  }

  getProjection(): CameraProjection {
    return this.projection;
  }

  setProjection(projection: CameraProjection): void {
    if (this.projection === projection) return;
    this.projection = projection;
    this.markProjectionDirty();
  }

  getOrthoHeight(): number {
    return this.orthoHeight;
  }

  setOrthoHeight(orthoHeight: number): void {
    if (!Number.isFinite(orthoHeight) || orthoHeight <= 0) {
      throw new Error('Camera orthoHeight must be a finite positive number.');
    }
    this.orthoHeight = orthoHeight;
    if (this.projection === 'orthographic') {
      this.markProjectionDirty();
    }
  }

  getPhysicalAperture(): CameraPhysicalAperture | undefined {
    return this.physicalAperture;
  }

  setPhysicalAperture(aperture: CameraPhysicalAperture | undefined): void {
    this.physicalAperture = aperture;
  }

  forwardDir(): Vec3 {
    const basis = this.computeBasis(this.rotationEuler);
    return [basis.forward[0], basis.forward[1], basis.forward[2]];
  }

  rightDir(): Vec3 {
    const basis = this.computeBasis(this.rotationEuler);
    return [basis.right[0], basis.right[1], basis.right[2]];
  }

  upDir(): Vec3 {
    const basis = this.computeBasis(this.rotationEuler);
    return [basis.up[0], basis.up[1], basis.up[2]];
  }

  /**
   * Display-pose getters: same shape as the target getters above, but the
   * interpolation is advanced first so the values reflect what the view /
   * projection matrices will use this frame. Renderer code (lighting, fog,
   * clustering, frame-hook contexts, etc.) should read these so the picture
   * stays consistent with the matrices; controllers and the HUD continue to
   * read the target getters so they keep operating on the user-authored
   * pose.
   */
  getDisplayLocation(): Vec3 {
    this.tickIfNeeded();
    return [this.displayLocation[0], this.displayLocation[1], this.displayLocation[2]];
  }

  getDisplayRotationEuler(): Vec3 {
    this.tickIfNeeded();
    return [
      this.displayRotationEuler[0],
      this.displayRotationEuler[1],
      this.displayRotationEuler[2],
    ];
  }

  getDisplayFovYRadians(): number {
    this.tickIfNeeded();
    return this.displayFovYRadians;
  }

  displayForwardDir(): Vec3 {
    this.tickIfNeeded();
    const basis = this.computeBasis(this.displayRotationEuler);
    return [basis.forward[0], basis.forward[1], basis.forward[2]];
  }

  displayRightDir(): Vec3 {
    this.tickIfNeeded();
    const basis = this.computeBasis(this.displayRotationEuler);
    return [basis.right[0], basis.right[1], basis.right[2]];
  }

  displayUpDir(): Vec3 {
    this.tickIfNeeded();
    const basis = this.computeBasis(this.displayRotationEuler);
    return [basis.up[0], basis.up[1], basis.up[2]];
  }

  getViewMatrix(): Float32Array {
    this.tickIfNeeded();
    this.updateViewMatrixIfNeeded();
    return this.viewMatrix;
  }

  getProjectionMatrix(): Float32Array {
    this.tickIfNeeded();
    this.updateProjectionMatrixIfNeeded();
    return this.projectionMatrix;
  }

  getViewProjectionMatrix(): Float32Array {
    this.tickIfNeeded();
    this.updateViewMatrixIfNeeded();
    this.updateProjectionMatrixIfNeeded();
    if (this.viewProjectionDirty) {
      multiplyMat4(this.viewProjectionMatrix, this.projectionMatrix, this.viewMatrix);
      this.viewProjectionDirty = false;
    }
    return this.viewProjectionMatrix;
  }

  /**
   * Project a world-space point into viewport pixel coordinates.
   *
   * The returned x/y are relative to the viewport/canvas origin (top-left),
   * not the browser window. If the point is outside the camera frustum or
   * behind the camera, returns `[NaN, NaN]`.
   */
  projectWorldToViewport(point: Vec3, viewportWidth: number, viewportHeight: number): [number, number] {
    if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
      return [Number.NaN, Number.NaN];
    }

    const vp = this.getViewProjectionMatrix();
    const clip = transformPointMat4(vp, point);
    const w = clip[3];
    if (!Number.isFinite(w) || Math.abs(w) < EPSILON || w <= 0) {
      return [Number.NaN, Number.NaN];
    }

    const ndcX = clip[0] / w;
    const ndcY = clip[1] / w;
    const ndcZ = clip[2] / w;
    if (
      !Number.isFinite(ndcX) ||
      !Number.isFinite(ndcY) ||
      !Number.isFinite(ndcZ) ||
      ndcX < -1 || ndcX > 1 ||
      ndcY < -1 || ndcY > 1 ||
      ndcZ < 0 || ndcZ > 1
    ) {
      return [Number.NaN, Number.NaN];
    }

    const x = (ndcX * 0.5 + 0.5) * viewportWidth;
    const y = (1 - (ndcY * 0.5 + 0.5)) * viewportHeight;
    return [x, y];
  }

  /**
   * Build a world-space ray from a viewport pixel coordinate.
   *
   * Inputs are viewport/canvas-relative pixel coordinates (top-left origin).
   * Returns `null` for invalid non-finite inputs or invalid viewport size.
   */
  rayFromViewport(viewportX: number, viewportY: number, viewportWidth: number, viewportHeight: number): Ray3 | null {
    if (
      !Number.isFinite(viewportX) ||
      !Number.isFinite(viewportY) ||
      !Number.isFinite(viewportWidth) ||
      !Number.isFinite(viewportHeight) ||
      viewportWidth <= 0 ||
      viewportHeight <= 0
    ) {
      return null;
    }

    this.tickIfNeeded();
    const basis = this.computeBasis(this.displayRotationEuler);
    const forward = basis.forward;
    const right = basis.right;
    const up = basis.up;

    const ndcX = (viewportX / viewportWidth) * 2 - 1;
    const ndcY = 1 - (viewportY / viewportHeight) * 2;

    if (this.projection === 'orthographic') {
      const halfHeight = this.orthoHeight * 0.5;
      const halfWidth = halfHeight * this.aspectRatio;
      const originOffset = add(scale(right, ndcX * halfWidth), scale(up, ndcY * halfHeight));
      const nearOffset = scale(forward, this.near);
      return {
        origin: add(add(this.displayLocation, originOffset), nearOffset),
        direction: [forward[0], forward[1], forward[2]],
      };
    }

    const tanHalfFov = Math.tan(this.displayFovYRadians * 0.5);
    const dir = normalize(
      add(
        add(forward, scale(right, ndcX * this.aspectRatio * tanHalfFov)),
        scale(up, ndcY * tanHalfFov),
      ),
    );
    return {
      origin: [this.displayLocation[0], this.displayLocation[1], this.displayLocation[2]],
      direction: dir,
    };
  }

  private validateProjection(): void {
    if (!Number.isFinite(this.near) || this.near <= 0) {
      throw new Error('Camera near must be a finite positive number.');
    }
    if (!Number.isFinite(this.far) || this.far <= this.near) {
      throw new Error('Camera far must be finite and greater than near.');
    }
    if (!Number.isFinite(this.aspectRatio) || this.aspectRatio <= 0) {
      throw new Error('Camera aspectRatio must be a finite positive number.');
    }
    if (!Number.isFinite(this.fovYRadians) || this.fovYRadians <= 0 || this.fovYRadians >= Math.PI) {
      throw new Error('Camera fovYRadians must be finite and between 0 and PI radians.');
    }
  }

  private snapDisplayToTarget(): void {
    this.snapDisplayLocationToTarget();
    this.snapDisplayForwardToTarget();
  }

  private snapDisplayLocationToTarget(): void {
    this.displayLocation = [this.location[0], this.location[1], this.location[2]];
    this.lastAdvanceMs = null;
    this.viewDirty = true;
    this.viewProjectionDirty = true;
  }

  private snapDisplayForwardToTarget(): void {
    this.displayRotationEuler = [
      this.rotationEuler[0],
      this.rotationEuler[1],
      this.rotationEuler[2],
    ];
    this.displayFovYRadians = this.fovYRadians;
    this.lastAdvanceMs = null;
    this.viewDirty = true;
    this.projectionDirty = true;
    this.viewProjectionDirty = true;
  }

  private tickIfNeeded(): void {
    // When an external driver (renderer's rAF loop) is feeding
    // `advanceInterpolation`, do not also tick on read. Reads happen
    // multiple times per frame (matrix builds, frame-hook contexts,
    // post stages); allowing each one to sample `performance.now()`
    // would split a single frame's easing into uneven sub-steps and
    // visibly stutter motion even though rAF pacing is steady.
    if (this.externallyDriven) return;

    // No-op when display already equals target — no clock work, no
    // matrix dirtying. Keeps idle frames cheap.
    const settled =
      this.displayLocation[0] === this.location[0] &&
      this.displayLocation[1] === this.location[1] &&
      this.displayLocation[2] === this.location[2] &&
      this.displayRotationEuler[0] === this.rotationEuler[0] &&
      this.displayRotationEuler[1] === this.rotationEuler[1] &&
      this.displayRotationEuler[2] === this.rotationEuler[2] &&
      this.displayFovYRadians === this.fovYRadians;
    if (settled) {
      this.lastAdvanceMs = null;
      return;
    }

    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (this.lastAdvanceMs === null) {
      this.lastAdvanceMs = now;
      return;
    }
    const dt = Math.max(0, (now - this.lastAdvanceMs) / 1000);
    this.lastAdvanceMs = now;
    if (dt <= 0) return;
    this.applyInterpolationStep(dt);
  }

  private applyInterpolationStep(dt: number): void {
    // Frame-rate-independent exponential easing: at the reference 60 Hz
    // each frame moves `positionInterpolationSpeed` / `forwardInterpolationSpeed`
    // of the remaining gap; longer dt naturally accumulates more easing
    // through the power. Position and forward (rotation + FOV) ease
    // independently, since they're driven by separate speeds.
    const positionAlpha =
      this.positionInterpolationSpeed >= MAX_INTERPOLATION_SPEED
        ? 1
        : 1 - Math.pow(1 - this.positionInterpolationSpeed, dt * REFERENCE_FRAME_HZ);
    const forwardAlpha =
      this.forwardInterpolationSpeed >= MAX_INTERPOLATION_SPEED
        ? 1
        : 1 - Math.pow(1 - this.forwardInterpolationSpeed, dt * REFERENCE_FRAME_HZ);

    let changed = false;
    const positionDistance = Math.hypot(
      this.location[0] - this.displayLocation[0],
      this.location[1] - this.displayLocation[1],
      this.location[2] - this.displayLocation[2],
    );
    if (this.positionInterpolationDistanceThreshold > 0 && positionDistance <= this.positionInterpolationDistanceThreshold) {
      this.displayLocation = [this.location[0], this.location[1], this.location[2]];
      changed = true;
    } else {
      for (let i = 0; i < 3; i += 1) {
        if (this.displayLocation[i] === this.location[i]) continue;
        const next = this.displayLocation[i] + (this.location[i] - this.displayLocation[i]) * positionAlpha;
        const settled = Math.abs(this.location[i] - next) < SETTLE_EPSILON;
        this.displayLocation[i] = settled ? this.location[i] : next;
        changed = true;
      }
    }

    const forwardDistance = Math.max(
      Math.abs(this.rotationEuler[0] - this.displayRotationEuler[0]),
      Math.abs(this.rotationEuler[1] - this.displayRotationEuler[1]),
      Math.abs(this.rotationEuler[2] - this.displayRotationEuler[2]),
      Math.abs(this.fovYRadians - this.displayFovYRadians),
    );
    if (this.forwardInterpolationDistanceThreshold > 0 && forwardDistance <= this.forwardInterpolationDistanceThreshold) {
      this.displayRotationEuler = [
        this.rotationEuler[0],
        this.rotationEuler[1],
        this.rotationEuler[2],
      ];
      this.displayFovYRadians = this.fovYRadians;
      changed = true;
    } else {
      for (let i = 0; i < 3; i += 1) {
        if (this.displayRotationEuler[i] === this.rotationEuler[i]) continue;
        const next =
          this.displayRotationEuler[i] +
          (this.rotationEuler[i] - this.displayRotationEuler[i]) * forwardAlpha;
        const settled = Math.abs(this.rotationEuler[i] - next) < SETTLE_EPSILON;
        this.displayRotationEuler[i] = settled ? this.rotationEuler[i] : next;
        changed = true;
      }
      if (this.displayFovYRadians !== this.fovYRadians) {
        const next =
          this.displayFovYRadians + (this.fovYRadians - this.displayFovYRadians) * forwardAlpha;
        const settled = Math.abs(this.fovYRadians - next) < SETTLE_EPSILON;
        this.displayFovYRadians = settled ? this.fovYRadians : next;
        changed = true;
      }
    }

    if (!changed) return;
    this.viewDirty = true;
    this.projectionDirty = true;
    this.viewProjectionDirty = true;
  }

  private markViewDirty(): void {
    this.viewDirty = true;
    this.viewProjectionDirty = true;
  }

  private markProjectionDirty(): void {
    this.projectionDirty = true;
    this.viewProjectionDirty = true;
  }

  private updateProjectionMatrixIfNeeded(): void {
    if (!this.projectionDirty) {
      return;
    }
    if (this.projection === 'orthographic') {
      setOrthographicWebGpu(
        this.projectionMatrix,
        this.orthoHeight * this.aspectRatio,
        this.orthoHeight,
        this.near,
        this.far,
      );
    } else {
      setPerspectiveWebGpu(
        this.projectionMatrix,
        this.displayFovYRadians,
        this.aspectRatio,
        this.near,
        this.far,
      );
    }
    this.projectionDirty = false;
  }

  private updateViewMatrixIfNeeded(): void {
    if (!this.viewDirty) {
      return;
    }

    const basis = this.computeBasis(this.displayRotationEuler);
    const forward = basis.forward;
    const right = basis.right;
    const up = basis.up;
    const loc = this.displayLocation;

    this.viewMatrix[0] = right[0];
    this.viewMatrix[1] = up[0];
    this.viewMatrix[2] = -forward[0];
    this.viewMatrix[3] = 0;

    this.viewMatrix[4] = right[1];
    this.viewMatrix[5] = up[1];
    this.viewMatrix[6] = -forward[1];
    this.viewMatrix[7] = 0;

    this.viewMatrix[8] = right[2];
    this.viewMatrix[9] = up[2];
    this.viewMatrix[10] = -forward[2];
    this.viewMatrix[11] = 0;

    this.viewMatrix[12] = -dot(right, loc);
    this.viewMatrix[13] = -dot(up, loc);
    this.viewMatrix[14] = dot(forward, loc);
    this.viewMatrix[15] = 1;

    this.viewDirty = false;
  }

  private computeBasis(rotationEuler: Vec3): {
    forward: Vec3;
    right: Vec3;
    up: Vec3;
  } {

    const pitch = rotationEuler[0];
    const yaw = rotationEuler[1];
    const roll = rotationEuler[2];

    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const cosRoll = Math.cos(roll);
    const sinRoll = Math.sin(roll);

    const forward: Vec3 = [
      clampMagnitude(sinYaw * cosPitch),
      clampMagnitude(sinPitch),
      clampMagnitude(-cosYaw * cosPitch),
    ];

    let right = normalize(cross(forward, [0, 1, 0]));
    if (Math.hypot(right[0], right[1], right[2]) < EPSILON) {
      right = [1, 0, 0];
    }
    let up = normalize(cross(right, forward));

    if (Math.abs(roll) > EPSILON) {
      const rolledRight: Vec3 = [
        right[0] * cosRoll + up[0] * sinRoll,
        right[1] * cosRoll + up[1] * sinRoll,
        right[2] * cosRoll + up[2] * sinRoll,
      ];
      const rolledUp: Vec3 = [
        up[0] * cosRoll - right[0] * sinRoll,
        up[1] * cosRoll - right[1] * sinRoll,
        up[2] * cosRoll - right[2] * sinRoll,
      ];
      right = normalize(rolledRight);
      up = normalize(rolledUp);
    }

    return {
      forward,
      right,
      up,
    };
  }
}
