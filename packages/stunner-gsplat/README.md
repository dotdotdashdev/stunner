# @dotdotdash/stunner-gsplat

A lightweight Gaussian-splat addon for Stunner that loads SOG, PLY, or zipped PLY assets and renders them through a custom WebGPU stage.

## Quick start

```ts
import { GSplatObject } from '@dotdotdash/stunner-gsplat';

const gsplat = await GSplatObject.fromSogUrl('/models/sog/shell-1.sog', device, camera);
```

See the core renderer documentation for the broader renderer extension model and stage hooks.

## Agent Skill

Use [the `stunner-gsplat` skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-gsplat) for selecting a splat format, wiring the stage, framing a capture, and checking compositing limits.

```sh
npx skills add dotdotdashdev/stunner --skill stunner-gsplat
```
