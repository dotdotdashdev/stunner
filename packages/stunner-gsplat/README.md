# @dotdotdash/stunner-gsplat

A lightweight Gaussian-splat addon for Stunner that loads SOG, PLY, or zipped PLY assets and renders them through a custom WebGPU stage.

## Quick start

```ts
import { GSplatObject } from '@dotdotdash/stunner-gsplat';

const gsplat = await GSplatObject.fromSogUrl('/models/sog/shell-1.sog', device, camera);
```

See the core renderer documentation for the broader renderer extension model and stage hooks.
