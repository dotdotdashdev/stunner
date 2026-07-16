# Gaussian splats (`@dotdotdash/stunner-gsplat`)

The Gaussian-splat addon renders SOG assets through a custom WebGPU stage, leaving the core renderer unchanged.

## Package boundaries

- `@dotdotdash/stunner-core` owns the renderer, camera, and post-graph hooks.
- `@dotdotdash/stunner-gsplat` owns download/ZIP parsing, SOG decode, canonical splat buffers, and the custom render stage.
- The demo app wires the stage into the sandbox example selector.

## Supported subset

| Feature | Status |
| --- | --- |
| SOG loading | Implemented for the sample archive format with ZIP + WebP payload decoding |
| SH0 flat diffuse color | Implemented |
| Depth-sorted alpha blending | Planned for follow-up work |
| PLY loader | Not yet implemented |

## Limitations

- Current implementation is a scaffold and is not yet fully visualized in the demo.
- SH bands beyond SH0 are not decoded in the initial version.
- The render stage uses the `pre-composite` injection point and does not write depth.
