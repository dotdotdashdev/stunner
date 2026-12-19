# @dotdotdash/stunner-react Renderer HUD Integration

Agent target: integrate `RendererHud` into a React app that owns renderer config state.

## Source of truth

- `packages/stunner-react/src/index.ts`
- `packages/stunner-react/src/hud/RendererHud.tsx`
- `stunner-demo/src/App.tsx`
- `stunner-demo/src/components/CanvasStage.tsx`
- `packages/stunner-core/src/renderer/RendererEngine.ts`

## Package surface

`@dotdotdash/stunner-react` exports:

- `RendererHud`
- Settings IO helpers:
  - `createDefaultPanelSettings`
  - `createDefaultSettingsPayload`
  - `applyPanelSettingsPatch`
  - `mergeSettingsPayload`
  - `parseSettingsPayloadJson`
  - `importSettingsFromObject`
  - `importSettingsFromJson`
  - `exportSettingsObject`
  - `exportSettingsJson`
  - `exportPanelSettingsPathObject`
  - `exportPanelSettingsPathJson`
  - `getPanelSettingsAtPath`
- `CameraTelemetry` type
- `PerformanceTelemetry` type
- `PanelSettings` type
- `SettingsPayload` type
- `SliderBounds` type

## Required props

`RendererHud` requires:

- `perfTelemetry`: `{ fps, presentedFps, frameIntervalMs, frameTimeMs, gpuFrameTimeMs, cpuUsagePercent, cpuMemoryMb, gpuUsagePercent, gpuMemoryMb, canvasWidthPx, canvasHeightPx }`. `fps` reflects the rendered frame cadence. `presentedFps` is an estimate that also accounts for GPU queue latency (`1000 / max(frameIntervalMs, gpuFrameTimeMs)`). The FPS cell shows both. `gpuFrameTimeMs` is sourced from `device.queue.onSubmittedWorkDone()` and is `0` until the first probe resolves.
- `cameraTelemetry`: `{ location, forward, fovDegrees, positionInterpolationSpeed, forwardInterpolationSpeed, positionInterpolationDistanceThreshold, forwardInterpolationDistanceThreshold }`.
- `onRendererConfigChange(config)`: callback receiving live `RendererConfig` updates.

Optional:

- `autoImportSettingsUrl`: URL to JSON settings payload auto-loaded by the HUD.
- `version`: optional label displayed next to the HUD title. Pass `STUNNER_VERSION` from `@dotdotdash/stunner-core` to show the installed engine version.

## Minimal integration pattern

```tsx
import { STUNNER_VERSION, type RendererConfig } from '@dotdotdash/stunner-core';
import { RendererHud } from '@dotdotdash/stunner-react';

export function RendererPanel({ onRendererConfigChange }: {
  onRendererConfigChange: (config: RendererConfig) => void;
}) {
  return (
    <RendererHud
      perfTelemetry={{
        fps: 0,
        presentedFps: 0,
        frameIntervalMs: 0,
        frameTimeMs: 0,
        gpuFrameTimeMs: 0,
        cpuUsagePercent: null,
        cpuMemoryMb: null,
        gpuUsagePercent: null,
        gpuMemoryMb: null,
        canvasWidthPx: null,
        canvasHeightPx: null,
      }}
      cameraTelemetry={{
        location: [0, 0, 0],
        forward: [0, 0, -1],
        fovDegrees: 60,
        positionInterpolationSpeed: 0.333,
        forwardInterpolationSpeed: 0.333,
        positionInterpolationDistanceThreshold: 0,
        forwardInterpolationDistanceThreshold: 0,
      }}
      onRendererConfigChange={onRendererConfigChange}
      autoImportSettingsUrl="/settings/default.json"
      version={STUNNER_VERSION}
    />
  );
}
```

## Data-flow model

- Your app owns canonical `RendererConfig` state.
- `RendererHud` builds a custom config and emits it via `onRendererConfigChange`.
- Your renderer host (`CanvasStage`-like component) consumes that config each frame.

## Settings JSON behavior

- Export is supported from the HUD UI.
  - Full export is available from the title-row export icon.
  - Canceling the native save picker dismisses the export. If the browser cannot
    complete a native save after selecting a file, the HUD downloads the JSON instead.
  - Per-disclosure and per-control exports are available from inline export icons and emit partial payloads under `panelSettings`.
- Import is supported from file picker.
- `autoImportSettingsUrl` is fetched with `cache: 'no-store'`.
- Partial import payloads merge onto current HUD state (only provided keys are patched).
- No legacy compatibility mapping is documented for deprecated field names.

### Auto-load convention

When using `autoImportSettingsUrl`, the demo integration loads a single per-example file:

- `/settings/<example>.<platform>.json`, where `<platform>` is `desktop` or `mobile`.
- For example, `/settings/pointLights.desktop.json`.

If the file is missing, the HUD keeps default settings.

## Integration notes

- The HUD imports its own CSS (`RendererHud.css`) internally.
- Debug views: `off`, `clusters`, `lights`, `shadows`, `emissive`.
- The HUD emits `createRendererConfig('custom', overrides)` output, not preset ladder switching.
- `Global Illumination` includes nested `Key Light` controls in the HUD.
- `Lights` is a standalone disclosure section (separate from `Clustering`).
- `Anti-Aliasing` is a standalone top-level disclosure.
  - `Mode` controls global AA (`none`, `fxaa`, `smaa`).
- `Performance` is a standalone top-level disclosure (alphabetical between `Motion Blur` and `Reflections`). Contains a `V-Sync` checkbox bound to `panelSettings.performance.vsync` and a `Target FPS` slider bound to `panelSettings.performance.targetFps` (range `[5, 240]`, integer step). See `performance-controls.md`. The disclosure also nests an `LOD` sub-disclosure with one control per `LodConfig` field (enabled checkbox, quality preset dropdown, instance density / tessellation factor / distance multiplier / shadow distance multiplier sliders, max texture size dropdown, mip LOD bias slider, max anisotropy dropdown), and inside that a `Texture Compression` sub-sub-disclosure with the `preferCompressedTextures` checkbox plus a per-family allowance row (`BC`, `ASTC`, `ETC2`). All sliders use the `lod-*` id family and round-trip through `exportSliderById` / `applyImportedSettings` / `exportDisclosure`. See `lod.md`.
- The HUD exposes a unified `Reflections` section with an `Enabled` checkbox that toggles between `none` and `probe` reflection paths, plus nested probe/planar controls.
- The top-level metric block shows FPS, resolution, and per-processor usage/memory rows (`CPU Usage / Memory` and `GPU Usage / Memory`). Camera
  position and forward are not shown there \u2014 they live inside the
  `Camera` disclosure as editable triplet inputs (three unlabeled
  number fields per row, one row each for `Position` and `Forward`).
  External camera updates flow into the fields via `cameraTelemetry`,
  while user edits commit to the camera on blur or `Enter` (Escape
  reverts) by emitting `onCameraChange({ position })` or
  `onCameraChange({ forward })`. Hosts must wire `onCameraChange` to a
  setter that calls `Camera.setLocation` / `Camera.lookAt` (see the
  `setCamera` block in `stunner-demo/src/components/CanvasStage.tsx`)
  for the fields to be writable; without it the inputs render but
  edits are no-ops.
- Settings imported through `autoImportSettingsUrl` (or the file
  picker) that include a `camera` payload emit `onCameraChange` with
  `snap: true`. Hosts should bypass interpolation and apply the new
  pose immediately when the flag is present \u2014 the demo's
  `CanvasStage.setCamera` calls `Camera.snapToTarget()` after
  applying. This prevents loading an example from animating the camera
  in from the previous example's pose. Manual edits from the
  `Position` / `Forward` triplet inputs do not set `snap`, so live
  pose tweaks continue to interpolate at the configured speed.
