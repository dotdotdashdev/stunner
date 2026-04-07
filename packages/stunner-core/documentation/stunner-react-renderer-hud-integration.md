# @stunner/react Renderer HUD Integration

Agent target: integrate `RendererHud` into a React app that owns renderer config state.

## Source of truth

- `packages/stunner-react/src/index.ts`
- `packages/stunner-react/src/hud/RendererHud.tsx`
- `stunner-demo/src/App.tsx`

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

- `renderBackend`: backend label from renderer initialization (`'webgl2'` or `'webgpu'`).
- `perfTelemetry`: `{ fps, frameIntervalMs, frameTimeMs }`.
- `cameraTelemetry`: `{ location, forward }`.
- `onRendererConfigChange(config)`: callback receiving live `RendererConfig` updates.

Optional:

- `autoImportSettingsUrl`: URL to JSON settings payload auto-loaded by the HUD.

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

## Settings JSON behavior

- Export is supported from the HUD UI.
  - Full export is available from the title-row export icon.
  - Per-disclosure and per-control exports are available from inline export icons and emit partial payloads under `panelSettings`.
- Import is supported from file picker.
- `autoImportSettingsUrl` is fetched with `cache: 'no-store'`.
- Partial import payloads merge onto current HUD state (only provided keys are patched).
- No legacy compatibility mapping is documented for deprecated field names.

## Integration notes

- The HUD imports its own CSS (`RendererHud.css`) internally.
- Debug view options include `off`, `clusters`, `lights`, `shadows`, `emissive`.
- The HUD emits `createRendererConfig('custom', overrides)` output, not preset ladder switching.
- `Global Illumination` includes nested `Key Light` controls in the HUD.
- `Lights` is a standalone disclosure section (separate from `Clustering`).
