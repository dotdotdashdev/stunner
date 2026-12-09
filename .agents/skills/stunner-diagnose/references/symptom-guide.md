# Isolate common rendering failures

| Observation | Next check |
| --- | --- |
| No GPU startup or frame metrics | Inspect the rejection from `start()`. Check the origin, canvas size, adapter and device availability. Confirm one owner is starting the renderer and disposing it on teardown. |
| Sky renders but the model does not | Test a procedural mesh in front of the same camera. Inspect the imported asset's load result, transforms, clipping, and culling. For glTF, preserve the texture library. For splats, check stage registration and format dispatch before checking mesh debug views. |
| Geometry shows in depth or normals but looks black | Add a known light and inspect lit scene color. Check base color textures, normal and tangent inputs, emissive settings, and exposure. If only post or composite output fails, disable one affected effect at a time and inspect the corresponding debug view. |
| Asset disappears only with custom compute or after resize | Disable optional stages, then re-enable one at a time. Check stage injection point, resource names and bind-group layout. For `gpuExternal` instances, check stride, offsets, shader locations, instance count, and world bounds. Rebuild app-owned GPU resources when an invalidation requires it. |
| Tick FPS looks steady but presentation is slow | Compare `gpuFrameTimeMs` to `frameIntervalMs` after queue samples arrive. If GPU completion exceeds the interval, isolate effects and resolution one at a time. If CPU frame time is high, investigate uploads, scene churn, and main thread work instead. |
| A lower LOD setting barely moves the frame time | Check which knobs the installed renderer actually consumes. In `0.4.3`, instance density is app-owned and mesh distance-based geometry swaps and fades are documented as type contracts. Start with a known consumed control, such as `performance.lod.renderScale`, and hold the camera and workload fixed. |

Consult `advanced/troubleshooting-external-integration.md` for stages and external instance layouts, and `lod.md` for configuration that affects the live renderer. When comparing performance, recheck the frame cap and vsync from `performance-controls.md`. Keep a record of which settings were changed and restore temporary debug views and effect toggles.
