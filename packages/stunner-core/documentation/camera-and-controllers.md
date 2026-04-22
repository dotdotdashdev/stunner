# Camera and Input Controllers

Agent target: use these classes to drive camera pose in `CanvasStage` and to play back authored camera animation.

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

`CameraOptions` / `CameraProjection`:

- `projection?: CameraProjection` — `'perspective' | 'orthographic'`. Defaults to `'perspective'`.
- `orthoHeight?: number` — vertical view extent in world units when `projection === 'orthographic'`.
- `physicalAperture?: CameraPhysicalAperture` — optional film-camera metadata consulted by post stages (depth-of-field, exposure):
  - `focalLengthMm?`
  - `sensorWidthMm?`
  - `fStop?`
  - `focusDistance?`
  - `shutterAngle?`
  - `exposure?` — exposure compensation in stops.

USD `UsdGeomCamera` populates these fields when present so DOF and motion-blur stages can read filmic intent directly off the camera.

## Input controllers

- `KeyboardController` — movement and look shortcuts (WASD + arrows).
- `MouseController` — look / pan / zoom interaction.
- `TouchController` — drag look and pinch zoom for touch devices.
- `DollyController` — filmic orbit + dolly + truck/pedestal around a focal `target`. Always tracks a target instead of strafing; left-button orbits, right-button trucks/pedestals, wheel dollies. Wire with `attach(canvas)` and call `update(camera)` once per frame; use `syncFromCamera(camera)` to seed orbit state from the current camera pose. Options: `target`, `distance`, `orbitSensitivity`, `panSensitivity`, `dollySensitivity`, `minDistance`, `maxDistance`.

## Timeline playback

`TimelineController` plays back keyframed camera poses (used for USD `UsdGeomCamera` xformOp animations, but generic):

- Construct with `new TimelineController(keyframes, options)` where each keyframe is `{ time, pose: { location, rotationEuler, fovYRadians? } }`. Keyframes must be sorted ascending by `time` (the controller does not sort).
- `TimelineControllerOptions`: `loop?` (default `false`), `interpolation?: 'held' | 'linear'` (default `'linear'`), `playing?` (default `false`).
- API: `play()`, `pause()`, `isPlaying()`, `update(dtSeconds, camera)` (advances time and applies the resulting pose), `seek(timeSeconds, camera)`, `getCurrentTime()`, `getDuration()`.
- Position and Euler rotation lerp componentwise; FOV lerps when both endpoints define it.

Neither `DollyController` nor `TimelineController` is wired into the demo's default `CanvasStage` plumbing — host code attaches them when needed.

## Agent guidance

- Always dispose controllers (call `detach(element)` for `MouseController` / `TouchController` / `DollyController`) when recreating camera/canvas bindings.
- Pick `DollyController` over `MouseController` when the host UX wants a focal-target-tracking camera (USD inspection, framing demos); pick `MouseController` for free-look / FPS-style navigation.
- When playing back a `TimelineController`, do not also drive the camera with an input controller in the same frame — the last writer wins and produces jitter. Pause the input controller while a timeline is playing.
