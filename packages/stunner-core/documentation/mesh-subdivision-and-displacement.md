# Mesh Subdivision And Displacement

Agent target: bake CPU-side subdivision and image/height displacement into engine geometry.

## Source of truth

- `packages/stunner-core/src/renderer/mesh/MeshDisplacement.ts`
- Vertex layout reference: `packages/stunner-core/src/renderer/mesh/MeshTypes.ts` (`VERTEX_STRIDE_BYTES`)

## Why CPU-side

WebGPU does not expose hardware tessellation, and bolting vertex-stage texture displacement onto the deferred g-buffer pipeline would still leave the shadow pass reading the original (non-displaced) geometry. Subdividing on the CPU and baking the displacement into the geometry produces a single source of truth that every pass (shadow / planar reflection / etc.) consumes consistently.

All helpers operate on the engine's interleaved vertex layout (`pos3, normal3, uv2, tangent4` — 12 f32s per vertex).

## Public API

```ts
import {
  subdivideGeometry,
  applyImageDisplacement,
  applyHeightDisplacement,
  recomputeFlatNormals,
  loadDisplacementImage,
  type HeightSampler,
  type DisplacementChannel,
  type ImageDisplacementOptions,
} from '@dotdotdash/stunner-core/renderer/mesh/MeshDisplacement';
```

### `subdivideGeometry(geometry, iterations, tessellationFactor?) -> MeshGeometry`

Uniformly subdivide every triangle by inserting midpoints on each edge (1 → 4 triangles per iteration). Position, normal, UV, and tangent are linearly interpolated along edges; normal/tangent are renormalized; tangent `w` (handedness) is preserved.

Each iteration multiplies vertex/index count by ~4. Budget accordingly.

`tessellationFactor` (default `1`) is multiplied into `iterations` before flooring; pass `RendererConfig.performance.lod.tessellationFactor` to let the LOD system scale displacement detail. Effective iteration count is `floor(iterations * tessellationFactor)` and is clamped to `>= 0`. See `lod.md`.

### `applyImageDisplacement(geometry, image, options) -> MeshGeometry`

Sample `image` (`ImageBitmap | HTMLImageElement`) at each vertex's UV (with the supplied tiling) and offset the position along the original normal by `height * scale + bias`. The image is decoded once via an offscreen canvas and read in sRGB → linear so luminance corresponds to perceived brightness in the source PNG/JPG. The geometry is mutated in place and returned.

`ImageDisplacementOptions`:

- `scale: number` — world-space height multiplier (required).
- `bias?: number` — constant world-space offset added to sampled height. Default `0`.
- `channel?: DisplacementChannel` — `'r' | 'g' | 'b' | 'a' | 'luminance'`. Default `'r'`.
- `uvScale?: [u, v]` — must match the material's `uvScaleOffset.xy`. Default `[1, 1]`.
- `uvOffset?: [u, v]` — must match the material's `uvScaleOffset.zw`. Default `[0, 0]`.
- `recomputeNormals?: boolean` — recompute per-vertex normals from the displaced positions afterwards. Default `true`.

### `applyHeightDisplacement(geometry, sampler, options) -> MeshGeometry`

Lower-level form: displace using a caller-supplied `HeightSampler = (u, v) => number`. Heights are interpreted in the same units as positions (metres). Same `ImageDisplacementOptions` shape.

### `recomputeFlatNormals(geometry) -> void`

Replace per-vertex normals with the area-weighted average of incident face normals, then reproject tangent xyz onto the new tangent plane (handedness `w` preserved). Authored normals are used as a *reference direction* — if a recomputed normal flips relative to the authored one (which happens on meshes with inconsistent winding such as `createCircle`'s centre-fan vs ring-strips), it is flipped back so the surface keeps facing the same way.

### `loadDisplacementImage(url) -> Promise<ImageBitmap>`

Convenience loader that fetches `url` and decodes it via `createImageBitmap` for use with `applyImageDisplacement`.

## Usage pattern

```ts
import { createCircle } from '@dotdotdash/stunner-core/renderer/mesh/MeshFactory';
import {
  subdivideGeometry,
  applyImageDisplacement,
  loadDisplacementImage,
} from '@dotdotdash/stunner-core/renderer/mesh/MeshDisplacement';

const base = createCircle({ radius: 15, radialSegments: 192, ringSegments: 96 });
// Optional extra resolution for higher displacement frequencies:
const dense = subdivideGeometry(base, 1);
const image = await loadDisplacementImage('/images/concrete.jpg');
applyImageDisplacement(dense, image, {
  scale: 0.04,
  bias: -0.02,
  channel: 'r',
  uvScale: [15, 15],
});
```

## Behavior notes

- Both subdivision and displacement happen at scene-build time; there is no runtime/per-frame cost beyond the larger vertex/index buffers.
- The engine has no `RendererConfig` group for displacement — opt-in is purely at the loader/scene-construction layer.
- Sampling density should match displacement frequency: rule-of-thumb is `>= 4` vertices across a single tile of the source texture along the densest direction. Bumping past ~6 stops paying dividends because GPU shading happens per-fragment, not per-vertex.
- Pre-subdivide *before* displacing — displacement reads UVs from the input vertices, so coarser inputs alias high-frequency height detail.
- `recomputeFlatNormals` operates on triangle areas (not soft-normal smoothing). For curved meshes you usually want to keep `recomputeNormals: true` (the default) so lighting picks up the new surface; for flat extrusions where you want hard creases, that is the desired behavior.
- Demo reference: `stunner-demo/src/examples/usd/porsche.ts` displaces a subdivided disc via the concrete albedo's red channel as a textured floor under the car.
- iOS Safari quirk: the height image is read back via a 2D canvas's `getImageData`. `OffscreenCanvas` 2D in WebKit has historically returned all-zero pixels after `drawImage(ImageBitmap)`, which silently flattens displaced geometry. `createImageHeightSampler` therefore prefers a real `HTMLCanvasElement` whenever `document` is defined and only falls back to `OffscreenCanvas` in worker contexts. Do not "simplify" that branch back to always using `OffscreenCanvas`.

## Agent guidance

- Treat these helpers as offline-style preprocessors: build the displaced geometry once when the scene is assembled (or after a parameter change), then hand it to `engine.setScene(...)` like any other `MeshGeometry`.
- Cache results keyed by the parameters that affect them (radius, segment counts, scale, bias, image URL). The porsche example has a representative cache pattern.
- Keep `uvScale` / `uvOffset` in lock-step with the consuming material's `uvScaleOffset` so relief peaks align with bright pixels of the source image.
- If a displaced mesh disappears, suspect winding flip — check that `recomputeFlatNormals`'s reference-direction protection still holds for your input mesh, or flip authored normals before displacing.
