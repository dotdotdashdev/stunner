# Settings IO API (`@dotdotdash/stunner-react`)

Agent target: import/export renderer HUD settings as objects or JSON strings, including partial payload workflows.

## Source of truth

- `packages/stunner-react/src/hud/SettingsIO.ts`
- `packages/stunner-react/src/index.ts`
- `packages/stunner-react/src/hud/RendererHud.tsx`

## Types

- `PanelSettings`
- `SliderBounds`
- `SettingsPayload`

`SettingsPayload` shape:

```ts
type SettingsPayload = {
  version?: 1;
  debugView?: DebugView;
  panelSettings?: Partial<PanelSettings>;
  sliderBounds?: Record<string, SliderBounds>;
  /**
   * Optional camera pose + projection. Hosts opt-in by passing
   * `getCurrentCamera`/`onCameraChange` to `RendererHud`. The renderer
   * applies whichever fields are present \u2014 `position`/`forward` snap or
   * interpolate the pose, `fovDegrees` updates vertical FOV, and
   * `positionInterpolationSpeed`/`forwardInterpolationSpeed` configure the
   * per-frame easing factors used by the camera's location and rotation +
   * FOV, respectively, while chasing future targets.
   */
  camera?: CameraSettings;
};

type CameraSettings = {
  position: [number, number, number];
  forward: [number, number, number];
  fovDegrees?: number;                    // default 60
  positionInterpolationSpeed?: number;    // default 0.333; 1 = snap
  forwardInterpolationSpeed?: number;     // default 0.333; 1 = snap
};
```

Schema notes:

- Global illumination fields are under `panelSettings.globalIllumination`.
- Key light azimuth/elevation are under `panelSettings.globalIllumination.keyLightAzimuthDeg` and `panelSettings.globalIllumination.keyLightElevationDeg`.
- Light shafts are nested under `panelSettings.emissiveEffects.lightShafts`.
- Performance scheduler controls are under `panelSettings.performance` (`vsync: boolean`, `targetFps: number` in `[5, 240]`). See `performance-controls.md`.
- Deprecated aliases (for example `lightingTuning`) are not part of this API.
- `RendererHud` import path supports legacy files that still place key light azimuth/elevation under `panelSettings.shadows`.

## Default constructors

- `createDefaultPanelSettings()`
- `createDefaultSettingsPayload()`

Use these to initialize app-owned settings state before applying patches.

## Import and merge helpers

- `parseSettingsPayloadJson(serialized)`
- `importSettingsFromObject(current, incoming)`
- `importSettingsFromJson(current, serialized)`
- `mergeSettingsPayload(current, incoming)`
- `applyPanelSettingsPatch(current, patch)`

Behavior:

- Import/merge is patch-based and deep-merges object branches.
- Missing keys do not reset existing state.
- `debugView` is validated against supported `DEBUG_VIEWS`; invalid values are ignored.

## Export helpers

- `exportSettingsObject(settings)`
- `exportSettingsJson(settings, space?)`
- `exportPanelSettingsPathObject(path, value)`
- `exportPanelSettingsPathJson(path, value, space?)`
- `getPanelSettingsAtPath(panelSettings, path)`

Use path-based exports to create partial files such as:

```json
{
  "panelSettings": {
    "emissiveEffects": {
      "lightShafts": {
        "intensity": 1.2
      }
    }
  }
}
```

## Example usage

```ts
import {
  createDefaultSettingsPayload,
  importSettingsFromJson,
  exportPanelSettingsPathJson,
  type SettingsPayload,
} from '@dotdotdash/stunner-react';

const current = createDefaultSettingsPayload();

const next = importSettingsFromJson(
  current,
  '{"panelSettings":{"globalIllumination":{"keyLightIntensity":6}}}',
);

const partial = exportPanelSettingsPathJson(
  ['emissiveEffects', 'lightShafts'],
  next.panelSettings.emissiveEffects.lightShafts,
);
```

## Agent guidance

- Prefer `SettingsIO` for non-UI settings workflows so app code and HUD behavior stay aligned.
- Keep partial files scoped to minimal keys to reduce accidental drift.
- Validate imported JSON source before persisting to project defaults.

## Preset files (integration note)

`SettingsIO` only merges payload objects. The conventional integration filename is simply `<example>.json`.
