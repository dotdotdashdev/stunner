# Hand off one camera between control modes

Create the mode controller once for the canvas, then pass the returned `frameHooks` into `RendererEngineOptions` before starting the engine. Compose with any existing `beforeFrame` callback. Switch modes explicitly and call `dispose()` during canvas cleanup.

```ts
import {
  DollyController,
  KeyboardController,
  MouseController,
  TimelineController,
  TouchController,
  type Camera,
  type RendererFrameHooks,
  type TimelineKeyframe,
  type Vec3,
} from '@dotdotdash/stunner-core';

type CameraMode = 'free' | 'dolly' | 'timeline';

export function createCameraModes(
  canvas: HTMLCanvasElement,
  camera: Camera,
  subject: Vec3,
  keyframes: TimelineKeyframe[],
) {
  const timeline = new TimelineController(keyframes);
  let mode: CameraMode | null = null;
  let dolly: DollyController | null = null;
  let releaseInput: (() => void) | undefined;

  function dispose() {
    releaseInput?.();
    releaseInput = undefined;
    dolly = null;
    timeline.pause();
    mode = null;
  }

  function setMode(next: CameraMode) {
    if (mode === next) return;
    dispose();
    mode = next;

    if (next === 'free') {
      const keyboard = new KeyboardController(camera);
      const mouse = new MouseController(camera, canvas);
      const touch = new TouchController(camera, canvas);
      releaseInput = () => {
        keyboard.dispose();
        mouse.dispose();
        touch.dispose();
      };
    } else if (next === 'dolly') {
      const controller = new DollyController({ target: subject });
      controller.syncFromCamera(camera);
      controller.attach(canvas);
      dolly = controller;
      releaseInput = () => controller.detach(canvas);
    } else {
      timeline.play();
    }
  }

  const frameHooks: RendererFrameHooks = {
    beforeFrame: ({ deltaTimeMs }) => {
      if (mode === 'dolly') dolly?.update(camera);
      if (mode === 'timeline') timeline.update(deltaTimeMs / 1000, camera);
    },
  };

  setMode('free');
  return { frameHooks, setMode, dispose };
}
```

This example resumes the existing timeline time when re-entering playback. Use `timeline.seek(keyframes[0].time, camera)` on entry to restart it, or start a new sequence whose first keyframe matches the displayed pose for a smooth handoff. For an exact cut, seek and then call `camera.snapToTarget()`. If orbit entry should preserve the look direction, derive an initial target on the current forward ray before syncing, then move that target deliberately toward the subject.
