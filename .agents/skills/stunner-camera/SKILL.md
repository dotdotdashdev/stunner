---
name: stunner-camera
description: Connect or switch Stunner camera controls for keyboard, mouse, touch, target-based dolly and orbit, and keyframed playback. Use for camera handoffs, framing, interpolation, and camera-driven picking or UI anchors.
---

# Connect Stunner camera controls

1. Keep one `Camera` attached to the renderer and choose the active control mode. Use `KeyboardController`, `MouseController`, and `TouchController` for free navigation, `DollyController` for a fixed subject, or `TimelineController` for an authored shot. The free navigation controllers can share a camera, but dolly and timeline updates should each own the pose while their mode is active.
2. Bind inputs once for the active mode. Mouse and touch controllers receive the camera and canvas in their constructors. The keyboard controller listens on `window` and runs its own input tick. Scope its lifetime to an active viewer so form fields and other controls can use the keyboard. Call `dispose()` on the free navigation controllers when leaving that mode or tearing down the canvas.
3. For dolly, choose the subject target, call `syncFromCamera(camera)` to seed the orbit from the current camera location, and `attach(canvas)` for input. Call `update(camera)` in the renderer's frame hook and `detach(canvas)` when leaving. Sync preserves the starting position relative to the target. It can change the view direction because the dolly always looks at its target.
4. For timeline playback, supply sorted keyframes in seconds and pass `deltaTimeMs / 1000` into `update` from the same frame hook. Disable user controllers during playback. `pause()` stops time advancement, but calling `update()` on a paused timeline still reapplies its pose. Stop calling it when returning control to the viewer. Use `snapToTarget()` for an intentional cut or scrub that should bypass camera smoothing.
5. Use target getters for interactive read-modify-write controls and display getters when a result must agree with the rendered view. For picking or labels, use `rayFromViewport` or `projectWorldToViewport` with canvas-relative coordinates and matching viewport units. Verify desktop and touch input, keyboard focus, and both directions of each mode transition without recreating the renderer.

## References

- [Camera mode handoffs](references/camera-modes.md) shows one renderer hook shared by free navigation, dolly, and timeline playback.
- Read `camera-and-controllers.md` under the installed `@dotdotdash/stunner-core` package's `documentation/` directory, or the [library guide](https://github.com/dotdotdashdev/stunner/blob/main/packages/stunner-core/documentation/camera-and-controllers.md), for interpolation, picking, gestures, and projection. The [demo canvas host](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/components/CanvasStage.tsx) shows the default free navigation setup and cleanup.
