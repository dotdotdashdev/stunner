# Sky And Environment

Agent target: configure the procedural sky, key-light sun disk, image-based environment lighting, and the optional textured sky-sphere mesh.

## Source of truth

- Procedural sky / horizon / fog blend config: `packages/stunner-core/src/renderer/config/RendererConfig.ts` (`EnvironmentConfig`, `GlobalIlluminationConfig`)
- Sky sphere factory: `packages/stunner-core/src/sky/SkySphere.ts`
- Public re-export: `packages/stunner-core/src/index.ts` and the `@dotdotdash/stunner-core/sky` subpath
- Scene-side IBL fields: `packages/stunner-core/src/renderer/mesh/SceneTypes.ts` (`SceneEnvironment`, `RenderScene.environmentMap`)
- WebGPU consumption: `packages/stunner-core/src/renderer/post/WebGpuPostGraph.ts` (`FrameUniforms` sky/horizon/keyLight fields)

## Procedural sky (`RendererConfig.environment`)

`EnvironmentConfig` drives the analytic sky drawn behind opaque geometry.

- `skyEnabled: boolean` — master switch. When `false`, the cleared color shows through.
- `horizonBlendStart: number` — view-direction Y at which the horizon band begins (negative = below the horizon line).
- `horizonBlendEnd: number` — view-direction Y at which the band has fully blended into `skyColorAboveHorizon`.
- `horizonFogInfluence: number` — `0..1` mix between the analytic horizon color and the fog color inside the band.
- `groundLift: number` — additive luminance added to `skyColorBelowHorizon` to keep the lower hemisphere from crushing to black under low key-light.
- `skyColorAboveHorizon: [r, g, b]` — linear color above the band.
- `skyColorBelowHorizon: [r, g, b]` — linear color below the band.
- `horizonFogColor: [r, g, b]` — color tint used when `horizonFogInfluence > 0`.

Defaults (see `ARTISTIC_BASE_CONFIG`): dusk-leaning blues with a slight warm horizon. Presets `low`/`medium`/`high`/`ultra` all share the same environment baseline.

## Key light sun disk (`RendererConfig.globalIllumination`)

The sun disk is rendered into the procedural sky using the renderer's directional key light:

- `keyLightEnabled`, `keyLightAzimuthDeg`, `keyLightElevationDeg` — sun orientation.
- `keyLightSourceVisible` — when `true`, the disk is drawn on the sky.
- `keyLightSourceEmissive` — when `true`, the disk also contributes to bloom/eye-adaptation.

Per-scene overrides on `RenderScene`:

- `keyLightDirection?: [x, y, z]` — surface-toward-light vector; overrides the config azimuth/elevation when present.
- `keyLightSourceSize?: number` — multiplier on the rendered sun disk radius (`1.0` = renderer default).

## Image-based environment (`RenderScene.environmentMap` / `RenderScene.environment`)

Two related but distinct fields exist on `RenderScene`:

- `environmentMap?: { textureId; intensity? }` — equirectangular panorama consulted by the WebGPU reflection pass when a reflected ray escapes probe / planar reflection coverage. Texture is resolved through `RenderScene.textureLibrary`.
- `environment?: SceneEnvironment` (`textureId?`, `intensity?`, `rotationY?`, `tint?`) — authored environment data populated by USD `UsdLuxDomeLight` and similar inputs. The current WebGPU post graph reads `environmentMap` for panorama-based reflection fallback and does not apply lighting from `environment` directly. See `usd-package.md` for imported scene data.

Either, both, or neither may be set. They are independent of the visible sky-sphere mesh below.

## Textured sky-sphere mesh (`createSkySphere`)

`createSkySphere(options)` returns a `SceneMeshInstance` you push into `scene.meshes`. It is a giant inverted UV sphere with an emissive-only, two-sided material that displays an equirectangular panorama as the visible sky behind opaque geometry.

```ts
import { createSkySphere } from '@dotdotdash/stunner-core/sky';
// or: import { createSkySphere } from '@dotdotdash/stunner-core';

scene.textureLibrary = scene.textureLibrary ?? {};
scene.textureLibrary['demo:sky'] = '/images/sky-3.png';
scene.meshes.push(
  createSkySphere({
    textureId: 'demo:sky',
    radius: 800,
    intensity: 1,
    blendAmount: 1,
    blendMode: 'alpha',
  }),
);
```

`SkySphereOptions`:

- `textureId: string` — id registered in `RenderScene.textureLibrary`. The image must be an equirectangular panorama where `u` maps to longitude (`u = 0` sits behind the viewer at `-Z`, sweeping CCW) and `v` maps to latitude (`v = 0` = top / `+Y`).
- `radius?: number` — defaults to `800`. Keep the camera inside the sphere and the visible surface within its far clip along the intended camera path.
- `widthSegments?: number` — defaults to `64`. Clamped to `>= 8`.
- `heightSegments?: number` — defaults to `32`. Clamped to `>= 4`.
- `intensity?: number` — emissive multiplier; defaults to `1`.
- `tint?: SkyTint` — `[r, g, b]` channel multiplier; defaults to `[1, 1, 1]`.
- `blendAmount?: number` — `0..1` alpha blend with the procedural sky / cleared color behind it; defaults to `1` (fully replace).
- `blendMode?: 'alpha' | 'additive' | 'multiply'` — composite mode when the sphere is rendered transparent. Defaults to `'alpha'`. `'additive'` and `'multiply'` always force the transparent path regardless of `blendAmount`.
- `materialName?: string` — defaults to `'sky-sphere'`.

Behavior notes:

- The mesh's material is `twoSided: true`, `castsShadows: false`, `receivesShadows: false`. The texture is bound to the `emissive` slot.
- The sphere is opaque when `blendAmount >= 0.999` and `blendMode === 'alpha'`; otherwise it routes through the transparent pass.
- Pair with `RenderScene.environmentMap` using the same `textureId` if you want the sphere's panorama to also drive the reflection fallback.
- Demo references: `stunner-demo/src/examples/usd/porsche.ts`, `stunner-demo/src/examples/usd/train.ts`, `stunner-demo/src/examples/usd/city.ts`.

## Agent guidance

- Use the procedural sky alone for scenes that don't need a panorama; it is free per pixel.
- Add `createSkySphere` when you want a specific photographic backdrop. Match its `textureId` to `RenderScene.environmentMap.textureId` so the visible sky and reflection environment agree.
- USD `UsdLuxDomeLight` populates `RenderScene.environment`. Add a sky sphere if you want to draw that panorama, or assign the resolved image to `environmentMap` if you want it used for reflection fallback.
- Tweak `environment.horizonFogInfluence` and `groundLift` together with `fog` to keep the analytic sky and fog readable across elevation changes.
