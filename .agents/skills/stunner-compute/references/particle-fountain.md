# Run the GPU particle fountain

Copy the [fountain example](../assets/particle-fountain/) to a standalone folder or open it in place. With Node.js 22.20 or later and a WebGPU-capable browser:

```sh
npm install
npm run dev
```

Open the localhost URL printed by Vite. The example defaults to 10,000 particles. Use the **Particles** selector to try 50,000 or 100,000, **Pause** to freeze the simulation while Stunner keeps rendering, and **Reset** to reseed the current count.

The demo uses `@dotdotdash/stunner-core` 0.5.0. If that release is still unpublished, run `npm pack --workspace @dotdotdash/stunner-core` from a matching library checkout. Copy the resulting `dotdotdash-stunner-core-0.5.0.tgz` into the example and run `npm install --no-save ./dotdotdash-stunner-core-0.5.0.tgz` in place of `npm install` above.

## What to reuse

- `main.ts` wires the controls and renderer. A `beforeFrame` hook creates the buffers and provides the current draw count. A single `pre-scene` stage encodes one update per renderer frame, including when there are additional views. An `afterFrame` hook updates the timing display at a low frequency.
- `fountain.ts` owns a fixed capacity of 100,000 and builds the `gpuExternal` bindings. `fountain.wgsl` updates each particle's position and velocity, respawns it at the end of its lifetime, and writes the instance streams. There is no neighbor search and no per-particle CPU upload or GPU readback.
- Particle state is two `vec4f` values (32 bytes). Standard instancing reads a 64-byte matrix at locations 4–7 and three 16-byte lanes at locations 8–10. Location 10 reads a single `float32` at offset 32 in the 48-byte custom record. Keep the unused padding so the following record stays aligned. The example writes the matrix and custom records from WGSL and tells Stunner to consume those same buffers as instance attributes.
- WGSL uses 128 invocations per workgroup, so 100,000 particles dispatch in 782 groups. The shader checks the active count before touching either storage or draw data. Capacity, draw count, and dispatch count are separate values. Changing the count resets the state in the existing buffers and keeps the renderer alive.

## Verify and extend

Try all three counts on the same view. **Simulation steps** should stop increasing while paused; pressing **Reset** while paused should return it to one, the dispatch that reseeds the buffers. Check that resizing keeps the current count and inspect the console for WebGPU and layout warnings. Compare **Stage CPU** and **GPU queue** timing in the UI; the latter is a whole-frame completion estimate. Keep camera, shadows, and render scale fixed when comparing counts.

For a pointer attractor, project the pointer into the scene on the CPU, pass the resulting world position in uniforms, and add an attraction term per particle. That still fits the in-place update pattern. Switch to read/write buffer pairs only when updates depend on other particles' previous states, as in Flocking.
