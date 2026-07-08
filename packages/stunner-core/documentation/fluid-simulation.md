# Fluid Simulation

Agent target: understand the GPU fluid-simulation system (`stunner-core`'s
`FluidSurface` class and `FluidMaterial` type), what stages it injects, what
renderer resources it depends on, and what knobs exist for tuning.

## Source of truth

- `packages/stunner-core/src/fluid/FluidSurface.ts`
- `packages/stunner-core/src/fluid/FluidTypes.ts`
- `packages/stunner-core/src/fluid/index.ts`
- `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts`
  (specifically `SCENE_UNIFORMS_WGSL` and the `stageResources` map)

## What it is, and what it isn't

Fluid is a **dynamic system**, not a model. It's deliberately separate
from `PbrMaterial` and the deferred-PBR draw path:

- A modeller can't author fluid the way they author a mesh. Fluid is
  procedural — animated by a Tessendorf-style fluid spectrum on the GPU.
- Its shading model (Fresnel-mixed sky reflection + screen-space scene-
  color refraction + sun specular + foam + SSS) is fundamentally
  different from the engine's deferred PBR path.
- It draws itself from its own `pre-post` stage AFTER all opaque +
  transparent scene geometry has settled into `scene-hdr`. Do NOT add
  anything from `FluidSurface` to `scene.meshes`.

## Public surface

```ts
import { FluidSurface, createDefaultFluidMaterial } from '@dotdotdash/stunner-core';

const fluid = new FluidSurface({
  size: 160,                         // tile size in world units (XZ)
  gridResolution: 256,               // FFT N (must be power of two)
  height: 0,                         // calm-fluid Y
  windDirectionDegrees: 35,
  windSpeed: 9,
  amplitude: 1.5,                    // post-FFT linear gain
  // Optional: 3 cascades (swell / chop / ripples). Defaults shown.
  // `windDirectionOffsetDegrees` adds to the global wind direction so
  // the chop and ripple bands cross the swell instead of marching in
  // lock-step — the visual difference between a single directional
  // spectrum and a real fluid.
  cascades: [
    { tileRepeats: 4,  weight: 1.0,  windDirectionOffsetDegrees: 0   },
    { tileRepeats: 20, weight: 0.5,  windDirectionOffsetDegrees: 30  },
    { tileRepeats: 80, weight: 0.25, windDirectionOffsetDegrees: -45 },
  ],
  material: createDefaultFluidMaterial(),
});

engineOptions.webGpuStages = [
  ...otherStages,
  ...fluid.stages,           // injects: 'fluid-fft' (pre-scene),
                             //          'fluid-shading' (pre-post)
];

// Supply the stage list before the engine starts. The current runtime takes
// the stage array from RendererEngineOptions during initialization, so
// changing it later will not retroactively inject additional stages.

// Cheap mutation — does not require re-baking the spectrum unless wind
// changes; amplitude is a post-FFT gain, foam/SSS live in the material.
fluid.setOptions({ amplitude: 0.6, windSpeed: 12 });
fluid.setOptions({ material: { foamStrength: 0.5 } });

// Tear down on dispose.
fluid.dispose();
```

## Architecture (compute pipeline)

`FluidSurface` injects two `WebGpuStage`s:

1. **`fluid-fft`** at `pre-scene`. Per cascade:
   - `bake` (one-shot per spectrum change): writes Phillips-spectrum
     `h0(k)` and `h0(-k)*` into per-cascade storage buffers. Uses
     hashed Gaussian noise so the CPU never uploads random numbers.
     The wind direction baked into the Phillips falloff is the global
     `windDirectionDegrees + cascade.windDirectionOffsetDegrees`, so
     each cascade can target a different swell heading.
   - `time-step` (per frame): evolves the height spectrum to
     `h(k,t) = h0·e^{iωt} + h0*·e^{-iωt}` with deep-fluid dispersion
     `ω = √(g·|k|)`, and ALSO writes the two Tessendorf horizontal-
     displacement spectra `Dx(k) = -i·(kx/|k|)·h(k)` and
     `Dz(k) = -i·(kz/|k|)·h(k)` into separate buffers.
   - **Stockham radix-2 IFFT ×3**: `log2(N)` horizontal + `log2(N)`
     vertical butterfly passes are run three times per cascade — once
     for the height channel and once each for `Dx` and `Dz`. Pairs of
     storage buffers ping-pong, and no bit-reversal pass is needed
     (auto-sort).
   - `pack`: normalises by `1/N²`, computes the finite-difference
     height gradient (used for shading normals), reads the spatial-
     domain `Dx` / `Dz` displacement directly, scales them by the
     `material.choppyScale` knob, applies the per-cascade weight, and
     writes everything into the cascade's field buffer.
2. **`fluid-shading`** at `pre-post`. Reads `scene-hdr` (refraction
   source), `scene-depth` (foam mask), and `scene-frame-uniforms`
   (FrameUniforms struct). Copies `scene-hdr → sceneCopy`, then draws a
   tessellated XZ plane that bilinear-samples each cascade's field and
   sums them.

### Cascades

The default 3-cascade configuration runs three independent IFFTs at
different physical scales (`spectrumSize = size / tileRepeats`) and
offsets each cascade's wind direction off the global heading so the
bands' crests cross diagonally instead of marching in lock-step:

| Cascade | tileRepeats | Physical size at 160 m mesh | Weight | Wind offset |
|---------|-------------|-----------------------------|--------|-------------|
| swell   | 4           | 40 m                        | 1.0    | 0°          |
| chop    | 20          | 8 m                         | 0.5    | +30°        |
| ripples | 80          | 2 m                         | 0.25   | −45°        |

Coprime-ish ratios make the visible repeat period of the sum far longer
than any single cascade. Each cascade tiles its field by `tileRepeats`
across the visible mesh; the seams tile cleanly because each spectrum is
periodic by construction.

`CASCADE_COUNT` is hardcoded to 3 in `FluidSurface.ts` so the WGSL bind group
layout for the render stage stays stable. Changing the count requires
updating the render shader's binding list and `FluidUniforms`.

### Per-frame dispatch budget

At `gridResolution = 256`, per frame the FFT stage issues:

- 3 × time-step (1 dispatch each)
- 3 × 3 × `2·log2(N)` butterfly passes = 3 cascades × 3 channels (h, Dx, Dz) × 16 passes = **144 dispatches**
- 3 × pack (1 dispatch each)
- 3 × bake — only when wind / cascade direction changes

≈ 150 compute dispatches/frame steady-state. A render pass with one
indexed draw of `(N+1)² ≈ 65k` vertices follows in `pre-post`. The 3×
butterfly multiplier is the cost of running real Tessendorf
horizontal-displacement IFFTs in addition to the height IFFT — the
previous gradient-approximation choppy was cheaper but produced
rounded crests instead of the pointed ones the spectrum implies.

## Render stage bindings

The `fluid-shading` stage owns this bind group layout:

| Binding | Resource                | Visibility           | Notes |
|---------|-------------------------|----------------------|-------|
| 0       | `FrameUniforms` buffer  | Vertex + Fragment    | from `stageResources['scene-frame-uniforms']` |
| 1       | `FluidUniforms` buffer  | Vertex + Fragment    | owned by FluidSurface |
| 2       | cascade 0 field         | Vertex (storage)     | dispX/Y/Z + dHdX/dHdZ per cell |
| 3       | cascade 1 field         | Vertex (storage)     |       |
| 4       | cascade 2 field         | Vertex (storage)     |       |
| 5       | `sceneCopy` (rgba16f)   | Fragment             | copy of `scene-hdr` for refraction |
| 6       | `sceneDepth`            | Fragment (depth_2d)  | from `scene-depth`, depth-only view, for foam |
| 7       | linear sampler          | Fragment             | for `sceneCopy` |

## Renderer resources consumed

- **`scene-hdr`** (texture handle): the post-scene HDR target. Copied
  into the FluidSurface-owned `sceneCopy` texture each frame so the fragment
  shader can sample colour BEHIND the fluid (WebGPU forbids reading from
  an attachment in the same pass).
- **`scene-depth`** (texture handle): the post-scene depth target. Used
  as a `texture_depth_2d` for the depth-edge foam pass. The FluidSurface stage
  attaches it as `depthReadOnly: true` in its render pass so other
  stages can still depth-test.
- **`scene-frame-uniforms`** (GPUBuffer): the engine's `FrameUniforms`
  buffer. FluidSurface's WGSL has a struct that mirrors `SCENE_UNIFORMS_WGSL`
  in `WebGpuPostGraph.ts`; **stage authors must keep these in sync** if
  the engine struct changes.

## `FluidMaterial` tunables

Defined in `FluidTypes.ts`. All linear-space.

| Field                | Default       | Effect |
|----------------------|---------------|--------|
| `deepColor`          | `[0.012, 0.06, 0.09]` | Sub-surface tint at grazing / deep view |
| `shallowColor`       | `[0.18, 0.36, 0.34]`  | Sub-surface tint when looking straight down |
| `fresnelF0`          | `0.02`        | Schlick F0 for air→fluid (physically ~0.02) |
| `reflectionStrength` | `1`           | Multiplier on Fresnel-mixed reflection |
| `refractionStrength` | `18`          | Screen-space UV displacement amplitude |
| `specularExponent`   | `720`         | Sun specular tightness (higher = sharper) |
| `specularIntensity`  | `6`           | Sun specular brightness |
| `reflectionTint`     | `[1, 1, 1]`   | Multiplier on procedural-sky reflection |
| `sssStrength`        | `0.5`         | Subsurface-scattering wrap-light strength |
| `sssColor`           | `[0.05, 0.45, 0.35]` | SSS tint (typically green) |
| `foamStrength`       | `0.35`        | Depth-edge foam intensity (fluid meets terrain) |
| `foamThickness`      | `1.5`         | Width of the foam band, metres |
| `foamColor`          | `[1, 1, 1]`   | Foam tint (currently overridden to white in shader) |
| `choppyScale`        | `0.7`         | Multiplier on the real Tessendorf horizontal-displacement IFFTs (`Dx`/`Dz`). 0 = round bumps; 0.5–1.3 = realistic pointed crests; >2 starts to fold/loop. |

## Limitations

- **WebGPU only.**
- **Opaque-only refraction source.** `scene-hdr` is sampled as the
  refraction backdrop. Transparent geometry that draws BEFORE the fluid
  pass shows up correctly; transparent geometry drawn AFTER fluid (none
  exists today) would not.
- **Single 3-cascade configuration.** Cascade count is hardcoded to 3.
- **`amplitude` is a post-FFT linear gain.** Re-tuning amplitude is
  cheap (no spectrum re-bake); re-tuning `windSpeed` or any cascade's
  `windDirectionOffsetDegrees` triggers a re-bake of all 3 cascade
  spectra.

## Agent guidance

- When extending `FluidMaterial`, also extend the WGSL `FluidUniforms`
  struct in `OCEAN_RENDER_SHADER`, the JS upload in
  `FluidSurface.uploadFluidUniforms`, and `FLUID_UNIFORM_FLOAT_COUNT`.
- When changing the `FrameUniforms` layout in `WebGpuPostGraph.ts`,
  update the mirror struct at the top of `OCEAN_RENDER_SHADER`.
- When adding a new render-stage texture binding, mirror entries in
  `renderBindGroupLayout`, the bind-group entries in the render stage's
  `execute()`, and the WGSL `@group(0) @binding(N)` declarations.
- Do not register FluidSurface meshes in `scene.meshes`. FluidSurface owns its own
  draw via `pre-post` injection and uses a separate `sceneCopy` / `sceneDepth`
  resource path rather than the standard scene-mesh draw path.
- Preserve the rule: **no backticks inside WGSL string templates**, even
  in comments — the host JS string is itself a template literal and a
  stray backtick will close it. Failures from the `skip-stage` policy
  are silent (`console.warn` only) so they're easy to miss.

