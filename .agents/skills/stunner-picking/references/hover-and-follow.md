# Run the hover and follow example

Copy the entire [example directory](../assets/hover-and-follow/) into a standalone folder or open it in place. With Node.js 22.20 or later and a WebGPU-capable browser:

```sh
npm install
npm run dev
```

Open the localhost URL shown by Vite. Two instances of one box mesh cross each other's path. Hover to follow an instance or click or tap to pin it. Turn on **Recheck hover as objects move** for strict hover with a stationary mouse. Use **Orbit camera** to check that a pinned bubble stays attached or **Pause models** to inspect an overlap. The **Pinned label** dropdown gives keyboard and touch users a direct way to pin either instance or clear the selection.

## Reuse the pattern

1. Keep an app-owned ID and transform per instance. The example updates the same matrices consumed by the renderer in `beforeFrame` and projects the bubble in `afterFrame`.
2. Choose a proxy appropriate to the geometry. The example uses axis-aligned bounds for upright boxes and compares ray distances. Crowd uses cylinders for upright characters. For rotated models that need tighter selection, intersect a proxy in the model's local space and convert the hit back to world space before comparing distances.
3. Anchor the label in model space. The example transforms an anchor above the box with `transformPointMat4`. Keep that projection logic for always-visible nameplates or waypoints, and omit hit testing if the app already knows which objects should get labels.
4. When retiring the host, remove pointer and keyboard listeners, clear selection, and stop updates with the renderer's disposal. For large scenes, narrow the raycast candidates or throttle strict hover if picking shows up in frame timings. A single selected label still needs only one projection per rendered frame.
