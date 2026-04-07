# Camera and Input Controllers

Agent target: use these classes to drive camera pose in `CanvasStage`.

## Source of truth

- `packages/stunner-core/src/camera/Camera.ts`
- `packages/stunner-core/src/camera/KeyboardController.ts`
- `packages/stunner-core/src/camera/MouseController.ts`
- `packages/stunner-core/src/camera/TouchController.ts`
- Wiring entry (demo-owned): `stunner-demo/src/components/CanvasStage.tsx`

## Camera responsibilities

- Position/orientation state
- View/projection matrix derivation
- Direction vectors used by renderer telemetry and shading helpers

## Controller responsibilities

- Keyboard: movement and look shortcuts
- Mouse: look/pan/zoom interaction
- Touch: drag look and pinch zoom

## Agent guidance

- Always dispose controllers when recreating camera/canvas bindings.
