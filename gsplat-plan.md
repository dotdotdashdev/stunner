# `@dotdotdash/stunner-gsplat` implementation plan

Status legend: `[ ]` todo, `[~]` in progress, `[x]` done, `[!]` blocked/needs decision

Branch: `splat`.

## Architecture decisions (locked in during planning)

- New workspace package `packages/stunner-gsplat` (`@dotdotdash/stunner-gsplat`), sibling
  to stunner-draco/stunner-usd. Zero runtime dependencies — web standards only:
  `fetch`, `DecompressionStream` (zip DEFLATE), `createImageBitmap` (webp decode),
  WebGPU (compute decode, storage buffers, custom render pipeline).
- stunner-core is NOT modified. Integration is 100% additive via existing public
  extension points: `RendererEngineOptions.webGpuStages` (custom WebGPU stage) and
  `onRendererInvalidated` (GPU resource reinit on device loss). No frame hooks needed
  because the stage closure holds a direct reference to the app's `Camera` object.
- Splats are rendered by OUR OWN pipeline inside a custom `WebGpuStage`, not through
  `RenderScene.meshes` / the PBR instanced path. `engine.setScene()` can stay an empty
  scene (`{ meshes: [], lights: [] }`) for the demo example.
- Injection point: `pre-composite` (reads `scene-hdr` + `scene-depth`, writes `scene-hdr`).
  Rationale: avoids interaction with AO/bloom/DOF ordering ambiguity; safest first choice.
  VERIFY empirically once implemented — if splats don't composite correctly (e.g. composite
  pass captured a stale bind group), fall back to `pre-post`.
- Depth-only test, no depth write: pipeline `depthStencil: { format: 'depth24plus',
  depthWriteEnabled: false, depthCompare: 'less' }` against the existing `scene-depth`
  view (already created with `TEXTURE_BINDING|RENDER_ATTACHMENT`, confirmed usable as a
  read-only depth attachment — precedent exists elsewhere in WebGpuPostGraph.ts at a
  pipeline using `depthWriteEnabled:false, depthCompare:'less-equal'`).
- Canonical in-memory splat representation (format-agnostic, GPU-resident):
  4 storage buffers, each `array<vec4f>` length = numSplats:
  - `positionsBuffer`: xyz = world position, w = 1 (pad)
  - `rotationsBuffer`: normalized quaternion xyzw
  - `scalesBuffer`: xyz = FINAL world-space scale (already exp()'d at decode time), w pad
  - `colorsBuffer`: rgb = FINAL SH0 base color 0..1, a = FINAL opacity 0..1 (already
    sigmoid()'d at decode time)
  All activation functions (exp, sigmoid, SH_C0 * coeff + 0.5) applied ONCE at load/decode
  time, not per-frame in the render shader. ~64 bytes/splat total (4x16B) — 271k splats
  (shell-1.sog) ≈ 17MB GPU memory. Fine.
- Every supported source format (SOG now, PLY later) has its own loader that populates
  these same 4 buffers, so there is exactly one render pipeline/shader for all formats.
- SH bands (view-dependent color, `shN_labels.webp` / `shN_centroids.webp` in SOG, or
  `f_rest_*` in PLY) are OUT OF SCOPE for v1. Only SH0 (flat diffuse color) is decoded.
  Document this explicitly as a limitation (mirrors stunner-usd's documented-limitations
  pattern). shell-1.sog does author 3 SH bands; v1 will just ignore them (still renders
  correctly, just without view-dependent specular-ish tinting).
- Depth sorting: back-to-front per-frame sort of splat indices for correct alpha blending.
  - One-time (per load) GPU->CPU readback of `positionsBuffer` into a cached
    `Float32Array` of centers (via a staging/copy buffer + `mapAsync`), needed only for
    CPU sort key computation (not needed for rendering itself).
  - Per-frame (throttled): recompute only when camera moved beyond a threshold distance
    or rotated beyond a threshold angle since the last sort (avoid re-sorting a static
    camera every frame — real perf win).
  - Sort algorithm: O(n) counting/bucket sort on quantized view-space depth
    (`dot(center - cameraPos, cameraForward)`), NOT `Array.prototype.sort` (O(n log n)
    comparison sort is measurably slower at 200k+ elements). ~4096 buckets across the
    frame's [minDepth,maxDepth] range, counting pass + prefix sum + scatter.
  - Upload resulting `Uint32Array` order to a GPU `orderBuffer` via
    `device.queue.writeBuffer` only on frames where the order actually changed.
  - Runs on the main thread for v1 (documented as fine for ~250k splats; moving to a
    Web Worker is a flagged, optional, non-blocking follow-up, not required for v1).
- Vertex shader (per splat instance, quad topology, instance_index -> order[instance_index]
  -> real splat index -> gather from the 4 storage buffers):
  - Uniforms needed (small, dedicated struct, NOT reusing stunner-core's internal
    SCENE_UNIFORMS_WGSL layout — fully independent bind group): viewMatrix, projMatrix
    (or combined viewProj), viewportWidth, viewportHeight, fovY (for focal length calc).
    Source these directly from `Camera.getViewMatrix()` / `getProjectionMatrix()` each
    frame (public methods already exist on `Camera` — no need to re-derive the
    right/up/forward math stunner-core's SCENE_SHADER does internally).
  - Build 3D covariance Σ = R·S·Sᵀ·Rᵀ from quaternion + scale.
  - Project to 2D screen-space covariance via the standard EWA/Jacobian approximation
    (public math from the original 3D Gaussian Splatting paper — implement from first
    principles, do not copy any engine's source).
  - Output a camera-facing quad sized/oriented from the 2D covariance's eigenvectors
    (or directly output the conic to the fragment shader and size the quad by
    3*sqrt(max eigenvalue) — simpler, standard approach).
  - Fragment shader: Gaussian falloff via the conic matrix, alpha = weight * splat
    opacity, premultiplied-alpha output `vec4(color*alpha, alpha)`, blend state
    `(srcFactor: 'one', dstFactor: 'one-minus-src-alpha')`.
- No modification to `SceneInstancedMesh`/`drawSource` — splats bypass that path entirely.

## SOG container format (verified against `stunner-demo/public/models/sog/shell-1.sog`)

- It's a plain ZIP (`PK\x03\x04` magic confirmed via hex dump). All entries in the sample
  file are STORED (compression method 0, CompressedLength == Length) — but the zip
  reader MUST also support DEFLATE (method 8) via `DecompressionStream('deflate-raw')`
  for robustness with other SOG files (Web Standard API, safe zero-dep choice).
- Entries seen: `license.txt`, `meta.json`, `means_l.webp`, `means_u.webp`, `quats.webp`,
  `scales.webp`, `sh0.webp`, `shN_labels.webp`, `shN_centroids.webp`.
- `meta.json` (this sample is **version 2**): `{version, asset, count, means:{mins,maxs,
  files:[means_l.webp,means_u.webp]}, scales:{codebook:[256 floats], files:[scales.webp]},
  quats:{files:[quats.webp]}, sh0:{codebook:[256 floats], files:[sh0.webp]},
  shN:{count,bands:3,codebook:[256 floats], files:[...]}}`.
- Target dequantization semantics (confirm exact formulas via a small decode-and-sanity-
  check pass in Phase 2 before building the full compute shader — do NOT assume without
  verifying against decoded value ranges):
  - means: 16-bit value reconstructed from `means_l`+`means_u` byte pair per axis,
    lerp(mins,maxs, u16/65535), then `sign(v) * (exp(|v|) - 1)` (log-space decode, lets
    the format cover large scene extents with 16-bit precision).
  - quats: per-splat 4 bytes; 3 of the 4 quaternion components are stored normalized
    `(byte/255 - 0.5) * sqrt(2)`, the 4th (largest-magnitude, dropped) component is
    reconstructed via `sqrt(max(0, 1 - sum(a²+b²+c²)))`; a 4th byte encodes which of the
    4 quaternion slots was reconstructed (a "mode" index).
  - scales: v2 = direct 256-entry `codebook` lookup by byte index (value is a LOG scale
    — apply `exp()` once at decode time into our canonical buffer). v1 (if encountered) =
    `lerp(mins,maxs, byte/255)`.
  - sh0 (base color + opacity): v2 = codebook lookup per RGB channel, final channel =
    `0.5 + codebookValue * 0.28209479177387814` (SH_C0 constant); opacity channel
    decode (raw byte vs sigmoid activation) MUST be verified empirically in Phase 2 —
    conflicting formula fragments were seen during research; resolve with a real decode
    + range sanity check, not by assumption.
  - shN (SH bands 1-3): NOT decoded in v1 (see scope decision above).
- GPU decode approach: decode each `.webp` via `createImageBitmap()`, upload to a plain
  `rgba8unorm` GPU texture via `copyExternalImageToTexture`, then run ONE compute pass
  (dispatched once per splat at load time, not per frame) that reads texel
  `(i % width, i / width)` from each source texture, applies the dequantization formulas
  above, and writes the final decoded values into the 4 canonical storage buffers.

## Phase 0 — Package scaffolding
1. [ ] Create `packages/stunner-gsplat/package.json` modeled on
   `packages/stunner-usd/package.json` (name `@dotdotdash/stunner-gsplat`, version must
   match the monorepo root version at time of release, `type:module`, `main`/`types`:
   `src/index.ts`, `exports: {".":"./src/index.ts","./*":"./src/*"}`, `files:[src,README.md]`,
   `peerDependencies: { "@dotdotdash/stunner-core": "^<root-version>" }` — NOTE: no other
   peer deps if the zero-dependency design holds), `repository.directory:
   packages/stunner-gsplat`, `publishConfig.access: public`.
2. [ ] Create `packages/stunner-gsplat/tsconfig.json` modeled on
   `packages/stunner-usd/tsconfig.json` (same compilerOptions; update `paths` to point at
   `../stunner-core/src`).
3. [ ] Create `packages/stunner-gsplat/README.md` (short, mirrors stunner-usd's README
   framing: what it is, install, quick example, link to the full doc in
   stunner-core/documentation/).
4. [ ] Create empty `packages/stunner-gsplat/src/index.ts` (placeholder export) and confirm
   `npm install` at repo root picks up the new workspace (`npm ls --workspaces`).
5. [ ] VERIFY: `npm run build --workspace=@dotdotdash/stunner-gsplat --if-present` and
   `npm run typecheck --workspace=@dotdotdash/stunner-gsplat --if-present` run clean
   (no-op is fine, just confirm npm resolves the workspace name correctly).

## Phase 1 — Zero-dependency ZIP reader
1. [ ] `src/container/ZipReader.ts`: parse End-Of-Central-Directory record (scan backward
   from EOF for signature `0x06054b50`), then Central Directory entries (signature
   `0x02014b50`) to get each entry's name, local-header offset, compression method,
   compressed/uncompressed size. Then read each Local File Header (`0x04034b50`) to get
   the actual data offset (accounting for variable-length filename/extra fields).
2. [ ] Support compression method 0 (STORED, passthrough) and method 8 (DEFLATE, via
   `new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(
   'deflate-raw'))).arrayBuffer()` or equivalent streaming pipe).
3. [ ] Export a small API: `async function readZipEntries(bytes: ArrayBuffer):
   Promise<Map<string, Uint8Array>>` (decode everything eagerly — archives here are a
   few MB, fine to hold fully in memory) or a lazier `getEntry(name)` accessor — decide
   based on simplicity; eager map is fine for v1.
4. [ ] Optional Node-side smoke script `packages/stunner-gsplat/scripts/smoke-zip.ts`
   (mirrors stunner-usd's Node smoke-script convention) that reads
   `stunner-demo/public/models/sog/shell-1.sog` from disk and asserts the expected 9
   entry names are all present with correct sizes (compare against the `Get-
   ChildItem`/`ZipFile` sizes already recorded above: license.txt=301,
   means_l.webp=813628, means_u.webp=284924, meta.json=15566, quats.webp=797816,
   scales.webp=778488, sh0.webp=880990, shN_centroids.webp=2570360,
   shN_labels.webp=521052).
5. [ ] VERIFY: run the smoke script with `node --experimental-strip-types` (or after a
   quick `tsc` transpile — match whatever convention stunner-usd's scripts use; check
   `stunner-usd/package.json`/scripts folder for the exact run command before assuming)
   and confirm all 9 entries decode with matching byte lengths.

## Phase 2 — SOG meta.json + dequantization spec validation
1. [ ] `src/formats/sog/SogMeta.ts`: typed parse of `meta.json` (version, means, scales,
   quats, sh0, shN sections) per the schema captured above.
2. [ ] Write a throwaway/temporary Node or browser test that decodes the FIRST ~10
   splats' means/scales/quats/sh0 CPU-side (plain JS, no GPU) using the formulas listed
   above, and sanity-checks: decoded positions fall within
   `[map(means.mins), map(means.maxs)]` per axis; decoded scale components are positive
   and within a plausible range (e.g. 1e-4..10); decoded quaternion has unit length
   (within 1e-3); decoded color channels are within [0,1] (clamp/document if not);
   decoded opacity is within [0,1].
3. [ ] Resolve the opacity-activation ambiguity (raw byte/255 vs `sigmoid(lerp(...))` vs
   `sigmoid(byte/255)`) using this sanity check — pick whichever formula produces
   opacities that look like a real dataset (mix of near-0 and near-1, not degenerate).
4. [ ] Document the FINAL, verified formulas directly as code comments in `SogLoader.ts`
   (not just this plan) once confirmed, since this is the trickiest, easiest-to-get-
   subtly-wrong part of the whole feature.
5. [ ] VERIFY: delete/inline the throwaway test once formulas are confirmed; the real
   `SogLoader` decode path (Phase 3) supersedes it.

## Phase 3 — Canonical GPU splat buffers + SOG GPU decode compute pass
1. [ ] `src/gpu/GSplatBuffers.ts`: define `GSplatBuffers` type (`positionsBuffer`,
   `rotationsBuffer`, `scalesBuffer`, `colorsBuffer`: all `GPUBuffer` with
   `STORAGE|COPY_DST` usage, plus `numSplats: number`) and a `disposeGSplatBuffers()`
   helper that destroys all 4 buffers.
2. [ ] `src/formats/sog/SogLoader.ts`:
   - `async function loadSogFromUrl(url: string, device: GPUDevice): Promise<{ buffers:
     GSplatBuffers; bounds: { center: [number,number,number]; radius: number } }>`.
   - fetch bytes -> `readZipEntries` -> parse `meta.json` -> for each of
     means_l/means_u/quats/scales/sh0: `createImageBitmap(new Blob([bytes]))` ->
     `copyExternalImageToTexture` into an `rgba8unorm` `TEXTURE_BINDING` texture sized to
     the bitmap's natural width/height.
   - Allocate the 4 canonical storage buffers sized `numSplats * 16 bytes` each.
   - Allocate a small uniform buffer carrying `means.mins/maxs`, the three 256-entry
     codebooks (scales/sh0 — pack as a `256x1` or a plain `array<f32,256>` uniform/
     storage array; note WGSL uniform buffer arrays need care with stride — consider a
     storage buffer instead of uniform for the codebooks to avoid alignment headaches),
     `numSplats`, source texture width/height.
   - WGSL compute shader (workgroup size e.g. 64, dispatched `ceil(numSplats/64)`):
     each invocation computes `i = global_id.x`, guards `i >= numSplats`, computes texel
     coord `(i % texWidth, i / texWidth)`, `textureLoad`s each source texture at that
     coord, applies the Phase-2-verified dequantization formulas, writes into
     `positionsBuffer[i]`, `rotationsBuffer[i]`, `scalesBuffer[i]`, `colorsBuffer[i]`.
   - Dispose the temporary source textures after the compute pass completes (they're
     load-time-only; the canonical buffers are what persists).
   - Compute `bounds` directly from `meta.means.mins/maxs` mapped through
     `sign(v)*(exp(|v|)-1)` per axis (cheap, CPU-side, no GPU readback needed for this).
3. [ ] VERIFY: after running the compute pass, copy a small slice (first ~16 splats) of
   each canonical buffer back to CPU (`mapAsync`) and log/assert the same range checks
   as Phase 2's manual decode, confirming the GPU compute path matches the verified CPU
   formulas exactly (catches transcription bugs going from JS to WGSL).

## Phase 4 — CPU centers cache + depth sort
1. [ ] `src/gpu/GSplatSort.ts`:
   - One-time: copy `positionsBuffer` fully to a staging buffer (`COPY_DST|MAP_READ`)
     and `mapAsync('read')` once at load completion to build a cached
     `Float32Array centersXYZ` (length `numSplats*4`, reuse the same vec4 stride or
     compact to xyz — either is fine, document choice).
   - `class GSplatSorter { constructor(numSplats); computeOrderIfNeeded(cameraPos,
     cameraForward, centersXYZ): Uint32Array | null }` — returns `null` when the camera
     hasn't moved/rotated past the configured thresholds (skip re-sort + skip GPU
     upload that frame).
   - Counting sort implementation: single pass to find min/max depth, second pass to
     bucket each splat index into ~4096 buckets by quantized depth, compute prefix sums,
     scatter into the final `Uint32Array` order (back-to-front, i.e. farthest first for
     correct alpha "over" compositing).
2. [ ] `orderBuffer: GPUBuffer` (`STORAGE|COPY_DST`, size `numSplats*4` bytes) created
   alongside the 4 canonical buffers; updated via `device.queue.writeBuffer` only on
   frames where `computeOrderIfNeeded` returned a non-null array.
3. [ ] VERIFY: with a static camera, confirm (via a counter/log) that re-sort only
   happens once at load and not every frame; with a moving camera, confirm resort
   frequency scales sanely (not every single frame during tiny mouse jitters — tune the
   movement/rotation thresholds).

## Phase 5 — Render pipeline + WebGpuStage integration
1. [ ] `src/gpu/shaders/GSplatShader.ts`: WGSL source (vertex + fragment) implementing
   the covariance-projection math described in "Architecture decisions" above. Bind
   group layout: binding 0 = camera/frame uniform (viewMatrix, projMatrix, viewport
   size), bindings 1-4 = the four canonical storage buffers (read-only), binding 5 =
   orderBuffer (read-only).
2. [ ] `src/gpu/GSplatRenderer.ts`:
   - `export function createGSplatWebGpuStage(loadResult, options: { camera: Camera;
     name?: string }): WebGpuStage` returning a stage with `injectionPoint:
     'pre-composite'`, `reads: [{name:'scene-hdr'},{name:'scene-depth'}]`,
     `writes: [{name:'scene-hdr'}]`.
   - Lazily create the `GPURenderPipeline` (cached on first `execute()` call, keyed by
     `context.device` so a device-loss reinit rebuilds it) with:
     `depthStencil: { format:'depth24plus', depthWriteEnabled:false, depthCompare:'less' }`,
     blend `(one, one-minus-src-alpha)`, `primitive: { topology:'triangle-list' }` (or
     `triangle-strip` for a 4-vertex quad — either works, pick `triangle-list` with a 6-
     index shared quad to match existing engine conventions like `SkyBillboard`).
   - `execute(context)`: update the small camera uniform buffer from
     `options.camera.getViewMatrix()/getProjectionMatrix()`; call
     `sorter.computeOrderIfNeeded(...)` and conditionally `writeBuffer` the order;
     `context.encoder.beginRenderPass({ colorAttachments:[{view: sceneHdr.view, loadOp:
     'load', storeOp:'store'}], depthStencilAttachment:{ view: sceneDepth.view,
     depthReadOnly:true }})`; set pipeline/bind group; `draw(6, numSplats)`; `end()`.
3. [ ] Register `onRendererInvalidated` handling: when `event.requiresSceneReinit` is
   true, null out the cached pipeline/bind group (NOT the canonical data buffers —
   those are independent of the swapchain/device... actually a full device-lost DOES
   invalidate all GPU objects including our storage buffers; on `device-lost`/
   `context-lost` the whole `GSplatLoadResult` must be treated as invalid and reloaded
   from scratch — confirm this against the compute-integration.md guidance and implement
   whichever is correct; document the decision).
4. [ ] VERIFY: build a minimal throwaway browser test page (or reuse the Phase 7 demo
   example early) rendering a tiny synthetic set of ~4 hand-authored splats (known
   position/color/scale/rotation, no SOG involved) to validate the covariance-
   projection math and blending look correct before pointing it at the real 271k-splat
   asset. This isolates shader-math bugs from data-decode bugs.
5. [ ] VERIFY against the real asset: point the pipeline at the Phase 3 output for
   `shell-1.sog` and visually confirm a recognizable shell shape renders, roughly
   correctly colored, without obvious depth-sort popping when orbiting the camera.

## Phase 6 — Public package API + PLY loader (secondary format)
1. [ ] `src/GSplatObject.ts`: high-level class wrapping load + stage creation +
   dispose, e.g. `class GSplatObject { static async fromSogUrl(url, device, camera):
   Promise<GSplatObject>; get webGpuStage(): WebGpuStage; get bounds(); dispose(): void }`.
   Exact shape TBD during implementation — keep it small and mirror the ergonomics of
   `loadUsdSceneFromUrl` (single async factory returning everything needed).
2. [ ] `src/formats/ply/PlyLoader.ts`: parse standard ASCII/`binary_little_endian` 3DGS
   PLY (`x,y,z,scale_0..2,rot_0..3,f_dc_0..2,opacity`, optional ignored `f_rest_*`).
   Decode directly into the same 4 canonical buffers: position = raw xyz; scale =
   `exp(scale_i)`; rotation = normalize (verify component order, standard convention is
   `rot_0=w,rot_1=x,rot_2=y,rot_3=z` — confirm against a real sample file if one becomes
   available, otherwise document the assumed convention clearly); color =
   `0.5 + f_dc_i * 0.28209479177387814`; opacity = `sigmoid(opacity)`. No GPU compute
   pass needed (values already per-vertex floats) — a straightforward CPU decode loop
   populating typed arrays, then one `device.queue.writeBuffer` upload per canonical
   buffer.
3. [ ] `src/index.ts`: export the public surface (`GSplatObject`, `loadSogFromUrl`,
   `loadPlyFromUrl`, `createGSplatWebGpuStage`, relevant types).
4. [ ] VERIFY: typecheck/build the full package; if no real `.ply` sample asset is
   available in the repo, at minimum unit-test the parser against a small hand-written
   PLY fixture string/buffer.

## Phase 7 — Demo example wiring
1. [ ] Copy `stunner-demo/public/models/sog/shell-1.sog` reference confirmed already in
   place — no asset work needed.
2. [ ] `stunner-demo/src/examples/gsplat.ts`: modeled on the `hills`/`flocking` example
   shape (returns `{ dispose, engineOptions: RendererEngineOptions }`), NOT the
   `modelsAndMaterials` shape (that pattern has no `webGpuStages`). Responsibilities:
   - Create/hold a `GPUDevice`? NOTE: examples don't normally get direct device access
     before the engine initializes — check how `hills`/`flocking` obtain `device` for
     their compute stages (likely lazily inside the stage's own `execute(context)` using
     `context.device`, not obtained externally). Follow the same lazy-init-inside-stage
     pattern for the SOG load + GPU decode (i.e. kick off `fetch`+zip+webp decode
     eagerly outside the device requirement, but defer texture/buffer/pipeline creation
     until the first `execute(context)` call supplies `context.device`).
   - Set initial camera position/lookAt from the loader's computed `bounds` (mirrors
     `modelsAndMaterials`' bounds-based placement helpers).
   - Return an empty `RenderScene` (`{ meshes: [], lights: [] }`) via the same
     `onSceneReady` callback signature used by `hills`/`flocking`.
3. [ ] `stunner-demo/src/components/CanvasStage.tsx`: add `'gsplat'` to the
   `SandboxExample` union; add `gsplatOptions?: GsplatExampleOptions` prop if any tunable
   knobs are needed (start minimal — likely none required for v1, confirm before adding);
   add a `startGsplatExample(...)` call gated on `exampleSelection === 'gsplat'`
   following the exact pattern used for `hillsController`/`flockingController` (including
   the `activeController` merge chain and disposal in the cleanup function).
4. [ ] `stunner-demo/src/examples/hud/ExampleSelectorHud.tsx`: add `'gsplat'` to
   `SANDBOX_EXAMPLES`.
5. [ ] `stunner-demo/src/App.tsx`: add `'gsplat'` handling wherever needed for parity
   with other examples (likely nothing beyond the selector, since v1 has no tunable
   options) — confirm by re-reading `App.tsx`'s full switch statements before deciding
   this step is actually a no-op.
6. [ ] Black background requirement: add a small `useEffect` in `App.tsx` (or wherever
   `rendererConfig` is set) that forces `skyEnabled:false` while `sandboxExample ===
   'gsplat'` and restores the prior value on switching away — confirmed mechanism:
   `RendererConfig.skyEnabled` gates the sky shader's background color (when false the
   background renders pure black per `SKY_SHADER`'s else-branch). Also ensure the
   returned `RenderScene` has no `environment` field set (no dome light/IBL).
7. [ ] Camera controls: confirmed FREE — `CanvasStage` already gives every example
   except `'spacecraft'` full keyboard+mouse+touch camera control automatically; no
   extra work needed here beyond NOT naming/treating the example as the vehicle case.
8. [ ] VERIFY: `npm run dev` in `stunner-demo`, select the new example from the HUD
   dropdown, confirm: black background, splat renders, camera orbits/pans/zooms via
   keyboard/mouse/touch identically to `modelsAndMaterials`, no console errors, no
   `WebGpuPostGraph` stage warnings (resource contract mismatches, layout mismatches).

## Phase 8 — Documentation updates
1. [ ] `packages/stunner-core/documentation/gsplat-package.md`: new doc, structured like
   `usd-package.md` (Package Boundaries, Public API, Pipeline, Supported Subset table,
   Limitations — explicitly list "no SH bands beyond SH0 (flat diffuse color only)",
   "no depth write (excluded from DOF/AO)", "single injection point pre-composite",
   Demo Pointers, See Also).
2. [ ] `packages/stunner-core/documentation/context.md`: add a routing entry, e.g. under
   a new "Gaussian splats (`@dotdotdash/stunner-gsplat` addon)" bullet list pointing at
   `gsplat-package.md` (and `advanced/pass-injection.md` / `advanced/compute-
   integration.md` as related reading), mirroring the existing USD entry's shape.
3. [ ] `packages/stunner-core/README.md`: add `@dotdotdash/stunner-gsplat` to the
   "Optional addons" install snippet list.
4. [ ] `stunner/README.md` (root, if it documents packages): check whether it lists
   packages by name and add the new one if so.
5. [ ] `packages/stunner-gsplat/README.md`: already created in Phase 0 — review/expand
   once the real API is finalized (Phase 6) so the quick-start example is accurate.
6. [ ] VERIFY: read back all touched docs once more for internal consistency (package
   name spelled identically everywhere, file paths correct, no dangling TODOs).

## Phase 9 — GitHub workflow / release pipeline
1. [ ] `stunner/.github/workflows/release.yml`:
   - Add a line to the `PACKAGE_SPECS` env block:
     `packages/stunner-gsplat|@dotdotdash/stunner-gsplat`.
   - Update the hardcoded count check `if [[ "$package_count" != 4 ]]` to `!= 5`.
2. [ ] `stunner/.github/workflows/ci.yml`: no changes expected (it operates generically
   across all workspaces via root `npm run <script> --if-present` / `npm pack --dry-
   run`) — confirm this assumption holds (re-read the file) rather than skipping the
   check.
3. [ ] VERIFY: no other workflow file hardcodes the package list — re-grep
   `.github/workflows/*.yml` for `stunner-usd`/`stunner-draco` to catch any other
   hardcoded references before considering this phase done.

## Phase 10 — Final full-repo verification
1. [ ] From `stunner/`: `npm install` (picks up new workspace), `npm run lint --if-
   present`, `npm run typecheck --if-present`, `npm run build --if-present` at root and
   per-workspace (`--workspaces`).
2. [ ] `npm audit --audit-level=high` (should be trivially clean given zero new
   dependencies).
3. [ ] `npm pack --dry-run --workspace=@dotdotdash/stunner-gsplat` to confirm the
   published file set (`src`, `README.md`) is correct and nothing extraneous leaks in.
4. [ ] Manually exercise the demo example end-to-end one more time after all doc/
   workflow changes (regressions can sneak in from unrelated edits).
5. [ ] Update `stunner/scripts/sync-version.mjs` usage/version-bump expectations if it
   enumerates packages by name (check the script; add stunner-gsplat if so).
6. [ ] Mark this plan fully complete; leave this file in place as a historical record
   (or prune once merged, per user preference at that time).

## Open questions to resolve during execution (not blocking plan approval)
- Exact SOG opacity activation formula (byte/255 raw vs sigmoid) — resolve in Phase 2.
- Whether `pre-composite` or `pre-post` is the visually-correct injection point —
  resolve empirically in Phase 5.
- Whether full GPU device loss should force a full SOG reload vs. just pipeline/bind-
  group recreation — resolve in Phase 5 step 3.
- Exact PLY quaternion component order convention — resolve in Phase 6 if/when a real
  sample is available.
