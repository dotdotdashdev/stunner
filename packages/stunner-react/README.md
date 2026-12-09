# @dotdotdash/stunner-react

React bindings for [@dotdotdash/stunner-core](https://www.npmjs.com/package/@dotdotdash/stunner-core).
Provides a ready-made `<RendererHud>` overlay component with a collapsible
settings panel (render quality, post-processing toggles, performance telemetry)
and an ergonomic settings I/O API.

## Install

```bash
npm install @dotdotdash/stunner-react @dotdotdash/stunner-core
```

Peer dependencies: `@dotdotdash/stunner-core ^0.5.0`, `react ^19.0.0`.

## Usage

The app owns the canvas and renderer. Pass camera and performance telemetry to `RendererHud`, then connect `onRendererConfigChange` to the existing engine. See `documentation/stunner-react-renderer-hud-integration.md` and `documentation/react-canvas-lifecycle.md` in the installed `@dotdotdash/stunner-core` package.

## Agent Skill

Use [the React skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-react) for a minimal host, HUD wiring, settings import and export, and keeping the renderer stable across React updates.

```sh
npx skills add dotdotdashdev/stunner --skill stunner-react
```

## License

MIT
