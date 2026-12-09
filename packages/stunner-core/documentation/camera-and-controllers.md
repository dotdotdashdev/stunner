# Camera and Input Controllers

Agent target: use these classes to drive camera pose in `CanvasStage` and to play back authored camera animation.

For guided workflows, use [`stunner-camera`](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-camera) to connect input and playback, or [`stunner-picking`](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-picking) to select objects and attach labels. The [skill catalog](https://github.com/dotdotdashdev/stunner#agent-skills) has installation commands.

## Source of truth

- `packages/stunner-core/src/camera/Camera.ts`
- `packages/stunner-core/src/camera/KeyboardController.ts`
- `packages/stunner-core/src/camera/MouseController.ts`
- `packages/stunner-core/src/camera/TouchController.ts`
- `packages/stunner-core/src/camera/DollyController.ts`
- `packages/stunner-core/src/camera/TimelineController.ts`
- Public re-exports: `packages/stunner-core/src/index.ts`
- Wiring entry (demo-owned): `stunner-demo/src/components/CanvasStage.tsx`

## Camera responsibilities

- Position/orientation state (`setLocation`, `setRotationEuler`, `lookAt`).
- View/projection matrix derivation.
- Direction vectors used by renderer telemetry and shading helpers.
- Target-based interpolation: every public setter writes a *target*
  pose; the displayed pose used to build view / projection matrices
  eases toward the target each frame using a frame-rate-independent
  exponential decay (`α = 1 - (1 - speed)^(dt * 60)`). Read paths are
  split:
  - **Target getters** — `getLocation()`, `getRotationEuler()`,
    `getFovYRadians()`, `forwardDir()`, `rightDir()`, `upDir()` —
    return the user-authored target. Controllers, the HUD, and any
    read-modify-write code (`getLocation()` → add delta →
    `setLocation()`) must use these so they always operate on the
    pose the user is steering toward, not the in-flight ease.
  - **Display getters** — `getDisplayLocation()`,
    `getDisplayRotationEuler()`, `getDisplayFovYRadians()`,
    `displayForwardDir()`, `displayRightDir()`, `displayUpDir()` —
    return the interpolated pose used by the current view and projection
    matrices. `RendererEngine` advances the easing once per rendered frame. Renderer
    code (lighting, fog, clustering, reflections, frame-hook
    contexts, etc.) must use these so the picture stays consistent
    with the matrices.

  To bypass interpolation entirely (scene reload, teleport, settings
  import that should snap), call `snapToTarget()`. Configure with
  `setPositionInterpolationSpeed(speed)` / `getPositionInterpolationSpeed()`
  (location) and `setForwardInterpolationSpeed(speed)` /
  `getForwardInterpolationSpeed()` (rotation + vertical FOV) — tracked
  independently so, e.g., position can snap while the look direction still
  eases. Valid range for both: `0.001 … 1`, where `1` snaps instantly and the
  default `0.333` (`DEFAULT_CAMERA_INTERPOLATION_SPEED`) reaches a third of
  the remaining gap each 1/60 s.

`CameraOptions` / `CameraProjection`:

- `projection?: CameraProjection` — `'perspective' | 'orthographic'`. Defaults to `'perspective'`.
- `orthoHeight?: number` — vertical view extent in world units when `projection === 'orthographic'`.
- `positionInterpolationSpeed?: number` — per-frame easing factor for location, in `[0.001, 1]`. Defaults to `0.333`.
- `forwardInterpolationSpeed?: number` — per-frame easing factor for rotation + vertical FOV, in `[0.001, 1]`. Defaults to `0.333`.
- `physicalAperture?: CameraPhysicalAperture` — optional film-camera metadata consulted by post stages (depth-of-field, exposure):
  - `focalLengthMm?`
  - `sensorWidthMm?`
  - `fStop?`
  - `focusDistance?`
  - `shutterAngle?`
  - `exposure?` — exposure compensation in stops.

USD `UsdGeomCamera` populates these fields when present so DOF and motion-blur stages can read filmic intent directly off the camera.

## Screen-space projection and picking rays

`Camera` now exposes two viewport-relative helpers for UI anchoring and mesh picking:

- `projectWorldToViewport(point, viewportWidth, viewportHeight): [number, number]`
  - Projects a world-space point into viewport pixel coordinates.
  - Coordinates are relative to the **canvas/viewport** (top-left origin), not the browser window.
  - Returns `[NaN, NaN]` when the point is behind the camera, outside the frustum, or the viewport size is invalid.
- `rayFromViewport(viewportX, viewportY, viewportWidth, viewportHeight): { origin, direction } | null`
  - Unprojects a viewport pixel into a world-space ray.
  - Returns `null` for non-finite inputs or invalid viewport dimensions.
  - Perspective mode: origin is camera location; direction points through the pixel.
  - Orthographic mode: direction is camera forward; origin is offset across the ortho plane and starts at near-plane depth.

Notes:

- Match the coordinate units to the viewport. For pointer events or DOM overlays in CSS pixels, subtract the canvas `getBoundingClientRect()` origin and use its `width` and `height`. Use `canvas.width` and `canvas.height` for coordinates in backing-buffer pixels.
- `projectWorldToViewport` uses the camera's current display pose (same pose used for rendering matrices), so projected coordinates stay consistent with what is on screen.
- `rayFromViewport` does not clip to viewport bounds; callers may pass out-of-range x/y to generate off-screen rays intentionally.

Quick picking pattern:

1. Convert pointer event coordinates into canvas-relative coordinates.
2. Call `rayFromViewport(x, y, viewportWidth, viewportHeight)`.
3. Intersect returned ray against scene bounds / BVH / mesh triangles.

## Input controllers

- `KeyboardController` — movement and look shortcuts (WASD + arrows + Space).
  - **Space lifts, Ctrl + Space descends.** Holding Space moves the
    camera up along world-up; adding Ctrl flips the sign so Ctrl +
    Space pedestals down. Ctrl is otherwise unmodified by the
    controller — it is reserved for this descent gesture so that
    Shift remains free as the precision modifier (see below).
  - **Shift modifier**: holding Shift alongside any movement (WASD,
    Space, Ctrl + Space) or look (arrow) key scales that frame's
    translation step and look-rate by `precisionModifierScale`
    (default `0.1`). Lets a user creep into framing without retuning
    the base `moveSpeed`. Combine freely with Ctrl: Shift + Space is
    a slow lift, Ctrl + Shift + Space is a slow descent. Shift was
    chosen over Ctrl because several Ctrl combos (e.g. `Ctrl+W`
    closes the tab, `Ctrl+S` saves the page) are non-cancelable in
    most browsers; the controller only consumes Ctrl when paired
    with a camera key, and avoids browser-reserved Ctrl letter
    combinations entirely.
- `MouseController` — look / pan / dolly interaction.
  - **Ctrl + wheel = vertical FOV control.** Wheel without Ctrl dollies
    the camera along its forward vector as before; with Ctrl held the
    wheel changes vertical FOV by `fovWheelStepDegrees` (default
    `0.25°` per ~100 px of `deltaY`) clamped to
    `[fovMinDegrees, fovMaxDegrees]` (defaults `30…120`). The same
    ctrl-wheel gesture is fired by trackpad pinch-zoom on most
    browsers, so pinching also changes FOV.
- `TouchController` — touch input for handheld devices.
  - One finger drag rotates the camera (look).
  - Two fingers pinch (distance change) dollies the camera along its forward vector.
  - Two fingers pan (centroid translation) trucks/pedestals the camera along its right and up vectors so the world appears to follow the fingers (drag-content semantics: fingers right ⇒ world right ⇒ camera left).
  - Pinch and pan are processed simultaneously each `touchmove`; both can be tuned with `rotationSpeed`, `zoomSpeed`, and `panSpeed` options (defaults `0.004`, `0.01`, `0.01`).
- `DollyController` — filmic orbit + dolly + truck/pedestal around a focal `target`. Always tracks a target instead of strafing; left-button orbits, right-button trucks/pedestals, wheel dollies. Wire with `attach(canvas)` and call `update(camera)` once per frame; use `syncFromCamera(camera)` to seed orbit state from the current camera pose. Options: `target`, `distance`, `orbitSensitivity`, `panSensitivity`, `dollySensitivity`, `minDistance`, `maxDistance`.

## Timeline playback

`TimelineController` plays back keyframed camera poses (used for USD `UsdGeomCamera` xformOp animations, but generic):

- Construct with `new TimelineController(keyframes, options)` where each keyframe is `{ time, pose: { location, rotationEuler, fovYRadians? } }`. Keyframes must be sorted ascending by `time` (the controller does not sort).
- `TimelineControllerOptions`: `loop?` (default `false`), `interpolation?: 'held' | 'linear'` (default `'linear'`), `playing?` (default `false`).
- API: `play()`, `pause()`, `isPlaying()`, `update(dtSeconds, camera)` (advances time and applies the resulting pose), `seek(timeSeconds, camera)`, `getCurrentTime()`, `getDuration()`.
- Position and Euler rotation lerp componentwise; FOV lerps when both endpoints define it.

Neither `DollyController` nor `TimelineController` is wired into the demo's default `CanvasStage` plumbing — host code attaches them when needed.

## Agent guidance

- Call `dispose()` on `KeyboardController`, `MouseController`, and `TouchController` when releasing their bindings. Call `detach(canvas)` on `DollyController` with the canvas it was attached to.
- Pick `DollyController` over `MouseController` when the host UX wants a focal-target-tracking camera (USD inspection, framing demos); pick `MouseController` for free-look / FPS-style navigation.
- When playing back a `TimelineController`, do not also drive the camera with an input controller in the same frame — the last writer wins and produces jitter. Update only the active controller. Stop calling `TimelineController.update()` when handing control back to input. Even when paused, `update()` applies the pose at the current playback time.
