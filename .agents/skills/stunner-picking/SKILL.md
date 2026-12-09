---
name: stunner-picking
description: Pick Stunner meshes or instances from pointer coordinates and attach screen-space UI to moving 3D objects. Use for ray unprojection, hover speech bubbles, click or tap selection, pinned inspectors, nameplates, and projected hotspots.
---

# Pick Stunner objects and attach labels

1. Convert `clientX` and `clientY` into canvas-relative coordinates using `getBoundingClientRect()`, then call `camera.rayFromViewport(x, y, rect.width, rect.height)`. Keep these in CSS pixels when your overlay uses CSS pixels. Keep the overlay origin aligned to the canvas or account for its offset. A pointer ray alone does not identify a mesh.
2. Intersect the ray with the app's current instance bounds. Crowd uses an upright cylinder for each character. Use the smallest positive intersection distance for overlapping candidates and store a stable instance ID. Resolve its current transform by ID, especially if lists are reordered, filtered, or rebuilt. If transforms exist only in GPU instance buffers, define how the app will obtain picking proxies before choosing a CPU raycast.
3. Follow the instance by transforming a local anchor, such as a point above the model, with its latest render transform. In the renderer's `afterFrame` hook, use `camera.projectWorldToViewport(anchor, rect.width, rect.height)` to position a DOM bubble. Hide the bubble if projection is non-finite or the instance is gone. Keep the text update separate from positioning and use `pointer-events: none` on a passive bubble so it cannot steal hover from the canvas.
4. Choose how selection behaves. For the Crowd-style follow behavior, pick on pointer movement and continue projecting the selected instance every frame. For strict hover, repick with the last pointer position when the scene or camera moves. For click or tap to pin, retain the picked ID until the user clears it. Clear unpinned hover on pointer leave. For known hotspots, skip raycasting and just project their anchors.
5. Test two overlapping instances, a stationary pointer over moving objects, camera movement, resize, and selection removal. Test a pointer on a high-DPI display without mixing backing-buffer and CSS coordinates. Projection checks the camera frustum but cannot tell whether a wall occludes the object. Add app-owned occlusion tests only when the UI should respect blockers.

## References

- [Hover and follow example](references/hover-and-follow.md) runs two animated instances with hover, pinning, and a DOM speech bubble.
- [Crowd's canvas host](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/components/CanvasStage.tsx) contains the ray hit test and bubble positioning. [Crowd's instance controller](https://github.com/dotdotdashdev/stunner-demo/blob/main/src/examples/crowd.ts) supplies live transforms.
- Read `camera-and-controllers.md` in the installed `@dotdotdash/stunner-core` package's `documentation/` directory for camera projection and picking conventions.
