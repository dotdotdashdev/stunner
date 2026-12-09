---
name: stunner-react
description: Integrate or repair a Stunner renderer in a React app. Use for canvas ownership, async startup and cleanup, Strict Mode or route remounts, RendererHud wiring, telemetry, and settings import or export.
---

# Integrate Stunner with React

1. Keep a stable client-side canvas above UI or routes that should share the renderer. Own a single `RendererEngine` in an effect tied to the canvas's lifetime. Use the installed core package and a compatible `@dotdotdash/stunner-react` if the app needs the HUD.
2. Guard async startup against cleanup. Dispose the engine on unmount and discard results from work that resolves after cleanup. Under development Strict Mode, skip startup if the first effect was already cleaned up. If startup was already in flight, dispose the stale instance again when it settles so it cannot leave a frame loop behind.
3. Update the existing renderer with `setScene` and `updateConfig`. Keep interactive props out of the effect that constructs the engine. For example switches, update the scene and release its resources while preserving the canvas. Leave frame timing to Stunner and keep React state updates for telemetry infrequent.
4. Pass camera and performance telemetry into `RendererHud`. Apply `onRendererConfigChange` to the live engine, and use `STUNNER_VERSION` from core for the optional `version` label. When accepting settings JSON, use the package's import and merge helpers to preserve unspecified fields. Wire `getCurrentCamera` and `onCameraChange` if the HUD should save or apply camera poses.
5. Verify that a parent re-render, HUD change, and any supported route or scene switch preserve the canvas. Exercise mount and unmount under Strict Mode. Check that an exported setting can be restored and that startup errors are visible.

## Find the matching docs

Read [the minimal React host](references/react-hud-example.md) for effect ownership and HUD wiring. Read the following files under the installed `@dotdotdash/stunner-core` package's `documentation/` directory, or `packages/stunner-core/documentation/` in a Stunner checkout:

- `react-canvas-lifecycle.md` for Strict Mode, HMR, routing, and SSR boundaries.
- `stunner-react-renderer-hud-integration.md` for telemetry, HUD controls, and camera handling.
- `settings-io-api.md` for typed settings, partial imports, and export helpers.
- `renderer-lifecycle-and-notifications.md` for invalidation and recovery of app-owned GPU resources.

If the installed documentation isn't available, use the [library documentation](https://github.com/dotdotdashdev/stunner/tree/main/packages/stunner-core/documentation) and confirm the API against the project's installed versions.
