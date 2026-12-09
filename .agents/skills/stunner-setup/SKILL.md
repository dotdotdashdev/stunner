---
name: stunner-setup
description: Start a Stunner WebGPU project or add a first Stunner canvas to a TypeScript web app. Use for npm integration, renderer startup, first meshes and lights, camera framing, resize, and WebGPU availability checks.
---

# Set up Stunner

1. Check the project's installed `@dotdotdash/stunner-core` version and bundler. In a consumer project, use the public package exports and compile its TypeScript source with the app's bundler. Resolve from npm unless the user is explicitly developing the library itself.
2. Give the canvas a nonzero CSS size, create a camera aimed at a procedural mesh, and include a light. Construct `new RendererEngine(canvas, config, camera)`, submit a `RenderScene` with `setScene`, and `await engine.start()`. Stunner owns the render loop and observes canvas size. The original `0.4.3` npm README has an older `initialize()` example; use the installed lifecycle guide and the corrected quick start below.
3. Check `window.isSecureContext` and `navigator.gpu` when startup fails. Use HTTPS or localhost. Catch `start()` rejection and show that the view could not start even if `navigator.gpu` exists, since adapter or device creation can still fail. For the initial check, leave optional addons and custom passes out of the scene.
4. Call `engine.dispose()` when the canvas is removed. Reserve `onRendererInvalidated` for coordinating app-owned GPU resources. Resize does not require creating a new renderer.
5. Verify the build and check that a lit mesh appears in a WebGPU browser, survives resize, and stops rendering on teardown. A successful build alone only verifies the bundling path.

## Find the matching docs

In a Stunner checkout, use `packages/stunner-core/README.md` and `packages/stunner-core/documentation/`. For an npm consumer, read the README and `documentation/` under the installed `@dotdotdash/stunner-core` package. If it isn't in the project's top-level `node_modules`, locate it using the project's package manager or the resolved `@dotdotdash/stunner-core` entry.

- `renderer-lifecycle-and-notifications.md` for startup and invalidations.
- `camera-and-controllers.md` and `mesh-and-light-factories.md` for framing and minimal geometry.
- `renderer-configuration.md` for quality presets and typed overrides.

The [library quick start](https://github.com/dotdotdashdev/stunner/tree/main/packages/stunner-core#quick-start) is a fallback when the installed docs aren't available. Verify any API differences against the version the project uses. The optional React package provides the HUD; a React host still owns the canvas and renderer lifecycle.
