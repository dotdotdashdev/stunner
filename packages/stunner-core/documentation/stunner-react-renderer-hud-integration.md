# @stunner/react Renderer HUD Integration

Agent target: integrate `RendererHud` into a React app that owns renderer config state.

## Source of truth

- `packages/stunner-react/src/index.ts`
- `packages/stunner-react/src/hud/RendererHud.tsx`
- `stunner-demo/src/App.tsx`
- `stunner-demo/src/components/CanvasStage.tsx`
- `packages/stunner-core/src/renderer/RendererEngine.ts`

## Package surface

`@stunner/react` exports:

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

- `renderBackend`: requested/preferred backend selection value (`'webgl2'` or `'webgpu'`).
- `perfTelemetry`: `{ fps, frameIntervalMs, frameTimeMs }`.
- `cameraTelemetry`: `{ location, forward }`.
- `onRendererConfigChange(config)`: callback receiving live `RendererConfig` updates.

Optional:

- `autoImportSettingsUrl`: URL to JSON settings payload auto-loaded by the HUD.
- `activeRenderBackend`: backend currently active at runtime after capability fallback.
- `availableRenderBackends`: allowed options for backend picker.
- `backendSelectionHint`: optional UX hint text for backend constraints.
- `onRenderBackendChange(backend)`: callback when user requests a backend change.

## Minimal integration pattern

```tsx
import { useCallback, useState } from 'react';
import { createRendererConfig, type RendererConfig } from '@stunner/core/renderer/config/RendererConfig';
import { RendererHud } from '@stunner/react';

const App = () => {
  const [rendererConfig, setRendererConfig] = useState<RendererConfig>(createRendererConfig('high'));

  const handleRendererConfigChange = useCallback((nextConfig: RendererConfig) => {
    setRendererConfig(nextConfig);
  }, []);

  return (
    <RendererHud
      renderBackend="webgpu"
      perfTelemetry={{ fps: 0, frameIntervalMs: 0, frameTimeMs: 0 }}
      cameraTelemetry={{ location: [0, 0, 0], forward: [0, 0, -1] }}
      onRendererConfigChange={handleRendererConfigChange}
      autoImportSettingsUrl="/settings/default.json"
    />
  );
};
```

## Data-flow model

- Your app owns canonical `RendererConfig` state.
- `RendererHud` builds a custom config and emits it via `onRendererConfigChange`.
- Your renderer host (`CanvasStage`-like component) consumes that config each frame.
- Backend preference is user intent; active backend is runtime truth after capability fallback.

## Backend notification and reload pattern

- Core backend events come from `RendererEngineOptions.onBackendChanged`.
- `CanvasStage` forwards backend updates to app state via an `onBackendReady`-style callback.
- On backend transition after initial boot, the demo remounts stage + HUD and reapplies per-example JSON settings.
- Reimport is forced by changing `autoImportSettingsUrl` query params when backend changes.

## Settings JSON behavior

- Export is supported from the HUD UI.
  - Full export is available from the title-row export icon.
  - Per-disclosure and per-control exports are available from inline export icons and emit partial payloads under `panelSettings`.
- Import is supported from file picker.
- `autoImportSettingsUrl` is fetched with `cache: 'no-store'`.
- Partial import payloads merge onto current HUD state (only provided keys are patched).
- No legacy compatibility mapping is documented for deprecated field names.

### Backend-specific auto-load convention

When using `autoImportSettingsUrl`, the demo integration supports a backend-specific filename convention:

- Primary: `<example>.<backend>.json`
  - Example: `pointLights.webgpu.json`
  - Example: `pointLights.webgl2.json`
- Fallback: `<example>.json`

Resolution order:

1. Try backend-specific URL.
2. If not found, retry with the backend-agnostic URL.

This allows a mixed setup where only selected examples define backend-specific variants, while all others continue to use a single `<example>.json` file.

## Integration notes

- The HUD imports its own CSS (`RendererHud.css`) internally.
- Debug view options are backend-specific and switch with active backend.
- WebGPU debug views: `off`, `clusters`, `lights`, `shadows`, `emissive`.
- WebGL2 debug views: `off`, `gbuffer-albedo`, `metallic-buffer`, `roughness-buffer`, `gbuffer-normals`, `gbuffer-depth`, `deferred-lighting`, `ssao-buffer`, `emissive-buffer`.
- The HUD emits `createRendererConfig('custom', overrides)` output, not preset ladder switching.
- `Global Illumination` includes nested `Key Light` controls in the HUD.
- `Lights` is a standalone disclosure section (separate from `Clustering`).
- `Anti-Aliasing` is a standalone top-level disclosure (separate from `WebGL2`).
  - `Mode` controls global AA (`none`, `fxaa`, `smaa`) for both backends.
  - The `WebGPU MSAA Samples` selector was removed when scene MSAA was fixed
    at `1x` (see `anti-aliasing.md`).
- The HUD exposes a unified `Reflections` section with an `Enabled` checkbox that toggles between `none` and `probe` reflection paths, plus nested probe/planar controls.
- In WebGL2 mode, emitted config is backend-clamped for light budgets (`maxPointLights`, `maxSpotLights`, `maxAreaLights`).
- The top-level metric block shows backend, FPS, and CPU/GPU usage. Camera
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
