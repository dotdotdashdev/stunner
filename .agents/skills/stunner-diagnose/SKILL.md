---
name: stunner-diagnose
description: Diagnose a Stunner WebGPU renderer that shows a black or blank canvas, missing or broken rendering, GPU errors, stutter, or low frame rate. Use for renderer startup, pipeline isolation, HUD debug views, and before-and-after performance measurement.
---

# Diagnose Stunner rendering

1. Record the installed versions, browser, device, canvas size, active example, preset, and first relevant console or network error. Establish whether startup failed, frames are running with broken scene output, or the output is correct but slow.
2. For startup, check HTTPS or localhost, `window.isSecureContext`, `navigator.gpu`, the exact `start()` error, and whether the canvas has a nonzero size. An available WebGPU API does not guarantee a working adapter or device. For failures that follow a resize, route change, or device loss, check renderer invalidation messages and whether the app is holding stale GPU objects.
3. For blank or broken frames, reproduce with a procedural mesh, one light, a known camera, and custom stages disabled. Bring back the failing asset or stage one at a time. Check its network responses, world-space bounds, camera clipping, material flags, and texture references before changing renderer defaults or shader code.
4. Use a debug view to answer one question at a time. `gbuffer-depth` and `gbuffer-normals` show whether geometry reached the scene prepass. `deferred-lighting`, `reflection`, `emissive`, and `bloom` isolate different outputs. Use the HUD selector or update `clustered.debugView` on the current config and restore the original value after diagnosis. Use [the symptom guide](references/symptom-guide.md) when baseline and final output differ.
5. For performance, let the scene warm up, then compare the same camera path, device, and resolution. Record presented versus tick FPS, `frameIntervalMs`, `frameTimeMs`, and `gpuFrameTimeMs`. The last value is an asynchronous queue completion estimate. `passTimings[].cpuTimeMs` measures CPU work, so it cannot tell you the GPU time of an individual pass.
6. Change one measured factor at a time. For GPU pressure, try internal render scale, shadow cost, or a specific post pass. For CPU pressure, look at scene updates, draw count, streaming, and per-frame UI work. Check the frame cap and vsync before calling the scene slow. Report the evidence, the smallest useful fix, and what could not be checked on the available hardware.

Use the installed core package's `documentation/` or `packages/stunner-core/documentation/` in a checkout. Start with `renderer-lifecycle-and-notifications.md`, `runtime-controls-and-debug-views.md`, `renderer-metrics.md`, `performance-controls.md`, and `webgpu-production-frame-pipeline.md` as the symptom warrants. The [online documentation](https://github.com/dotdotdashdev/stunner/tree/main/packages/stunner-core/documentation) may describe a newer version.
