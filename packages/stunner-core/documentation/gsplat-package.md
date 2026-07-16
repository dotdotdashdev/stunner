# Gaussian splats (`@dotdotdash/stunner-gsplat`)

The Gaussian-splat addon renders 3D Gaussian Splatting (3DGS) assets through a
custom WebGPU stage, leaving the core renderer unchanged. It implements real
EWA (Elliptical Weighted Average) covariance splatting (Zwicker et al. 2001 /
Kerbl et al. 2023), not a billboard/point-sprite approximation.

## Package boundaries

- `@dotdotdash/stunner-core` owns the renderer, camera, and post-graph hooks.
- `@dotdotdash/stunner-gsplat` owns asset loading (SOG and PLY), canonical
  splat buffers, and the custom render stage (projection, depth sort,
  rasterization).
- The demo app (`stunner-demo/src/examples/gsplat.ts`) wires the stage into
  the sandbox example selector and supplies asset-specific framing (a
  corrective rotation) and a slow yaw-spin animation.

## Package structure

Mirrors the `stunner-usd`/`stunner-draco` addon shape:

- `src/sog/` — SOG format loader (`SogLoader.ts`, ZIP + WebP payload decode)
  and metadata parser (`SogMeta.ts`).
- `src/ply/` — `PlyLoader.ts`, a binary PLY loader for raw/uncompressed
  3DGS assets (see "Asset formats" below).
- `src/container/` — `ZipReader.ts`, a zero-dependency ZIP reader shared by
  both loaders.
- `src/renderer/GSplatRenderer.ts` — the WebGPU stage: one-time SOG decode,
  per-frame EWA projection, back-to-front counting sort, and rasterization.
- `src/renderer/GSplatBuffers.ts` — the canonical per-splat GPU buffer set
  (`positions`/`rotations`/`scales`/`colors`, all `vec4f`-per-splat storage
  buffers) shared by every asset format.
- `src/GSplatObject.ts`, `src/index.ts` — public API surface.
- Exports `STUNNER_GSPLAT_VERSION`, matching the `stunner-core`/`stunner-usd`
  version-export convention.

## Asset formats

`createGSplatWebGpuStage(sourceOrLoadResult, options)` accepts either a URL
string or an already-loaded result object:

| Extension | Loader | Notes |
| --- | --- | --- |
| `.sog` | `loadSogFromUrl` | Production format: ZIP archive of `meta.json` + WebP-encoded, quantized attribute textures (PlayCanvas SOG spec). Needs a one-time GPU decode compute pass. |
| `.ply` | `loadPlyFromUrl` | Standard binary-little-endian "INRIA-style" 3DGS PLY (raw per-splat floats). No GPU decode needed — attributes are already canonical. |
| `.zip` | `loadPlyFromUrl` | A ZIP archive wrapping a `.ply` file. Detected via the `PK\x03\x04` local-file-header magic bytes; the first `.ply` entry is extracted via `readZipEntries`. |

Both loaders produce a `GSplatSource` (`GSplatLoadResult` tagged
`kind: 'sog'`, or `GSplatRawLoadResult` tagged `kind: 'raw'`) with a common
`buffers`/`bounds` shape. The renderer's one-time decode step (and its GPU
resources) only exists for `kind: 'sog'` sources; raw sources start with
`decoded` already `true` and skip it entirely.

PLY vertex properties consumed: `x, y, z`, `f_dc_0..2` (SH0, gamma-space,
same `0.5 + 0.28209479177387814 * coeff` + sRGB-to-linear conversion as the
SOG `sh0` payload), `opacity` (pre-sigmoid logit), `scale_0..2` (log-scale,
needs `exp()`), `rot_0..3` (raw `(w, x, y, z)` quaternion, normalized and
reordered to this engine's `(x, y, z, w)` convention). Higher-order SH
bands (`f_rest_*`) are tolerated in the header/stride computation but not
decoded — only the SH0 diffuse term is rendered.

Use the PLY/ZIP path for validating the renderer against an uncompressed
reference asset; ship the SOG asset in production (far smaller, and this is
the only path this addon currently optimizes storage for).

## Rendering pipeline

Per frame, in order (see the doc comments in `GSplatRenderer.ts` for the
full derivation):

1. **Decode** (SOG sources only, once) — unpacks the quantized SOG textures
   (log-domain means, "smallest-three" quaternions, per-axis log-scale
   codebook indices, gamma-space SH0) into canonical world-space
   `positions`/`rotations`/`scales`/`colors` buffers.
2. **Project** (every frame) — projects each splat's 3D covariance
   (rotation × anisotropic scale) into a 2D screen-space covariance via the
   EWA Jacobian, producing a conic (inverse 2D covariance), a clip-space
   center, and a pixel-space bounding radius. Also computes each splat's
   positive view-space depth and atomically tracks the min/max depth across
   the frame.
3. **Back-to-front depth sort (GPU counting sort)** — `clear` → `project`
   (above) → `bucketize` (65536 depth buckets spanning the actual per-frame
   min/max depth) → `scan-shift` → 16 Hillis-Steele prefix-scan steps →
   `placement`. ~20 dispatches/frame total. Replaced an earlier GPU bitonic
   sort (~190 dispatches/frame), which dominated frame time even on capable
   GPUs. `clear` must run before `project` in the same frame, since
   `project`'s atomics depend on `clear` having just reset the depth range.
4. **Render** — draws one axis-aligned screen-space quad per splat
   (instanced, indexed through the sorted order for correct back-to-front
   alpha compositing), sized to the projected bounding radius. The
   fragment shader evaluates a true elliptical Gaussian via the conic and
   outputs **premultiplied** color (`color.rgb * alpha, alpha`); the blend
   state's color factor is `one` (not `src-alpha`), which is required for
   correct "over" compositing with premultiplied output.

## Options

- `camera` — required for projection; supplies view/projection matrices,
  vertical FOV, and near clip.
- `name` — stage name (defaults to `'gsplat'`).
- `modelRotation` — a corrective `(x, y, z, w)` quaternion applied to every
  splat's position and orientation before projection. Intentionally a
  per-call option (not baked into either loader), since it corrects for a
  specific asset's capture orientation, not anything about the asset
  format. `GSplatWebGpuStage.setModelRotation(quat)` lets a caller replace
  it every frame (e.g. to animate a slow yaw spin on top of a static
  upright correction — see `stunner-demo/src/examples/gsplat.ts`).

## Injection point

The stage runs at `'pre-post'` (immediately after the scene prepass), not
`'pre-composite'`: the AO/bloom/DOF/motion-blur chain reads `scene-hdr` well
before `pre-composite` runs, and consumes its own output rather than
`scene-hdr` directly for the final composite — writing to `scene-hdr` any
later than `pre-post` never reaches the screen.

## Limitations

- SH bands beyond SH0 (flat diffuse color only) are not decoded or
  rendered, for either asset format.
- The render stage does not write depth, so it does not occlude or get
  occluded by opaque scene geometry via the depth buffer — it composites
  purely by injection-point ordering.
- Numeric quantities and shader math assume the SOG spec's and standard
  3DGS PLY's specific conventions (documented above); other 3DGS variants
  (e.g. different SH normalization or opacity activation) are not handled.
