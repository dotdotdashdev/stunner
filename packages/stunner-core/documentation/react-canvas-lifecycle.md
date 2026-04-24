# React Canvas Lifecycle & Stability

Agent target: mount a Stunner canvas in a React app without losing the
WebGPU device, leaking renderer instances, or thrashing GPU resources
on parent re-renders, route transitions, or HMR.

## Why this matters

`RendererEngine` owns a long-lived `GPUDevice`, a configured
`GPUCanvasContext`, a render-graph, and per-scene GPU resources
(buffers, pipelines, bind groups, textures). Those objects are bound
to a specific `HTMLCanvasElement`. If React unmounts and remounts the
canvas — or if the engine effect re-runs on every render — you get
some combination of:

- "Canvas already configured" / `getContext('webgpu')` returning a
  stale context.
- `Device is lost` warnings followed by black frames.
- Two engines fighting over one canvas, each running its own
  `requestAnimationFrame` loop (visible as doubled CPU cost in the HUD
  and stuttering frame intervals).
- Lost example state (camera pose snaps back, animations restart,
  particles vanish) because the engine was torn down and rebuilt mid
  navigation.

The fix is structural: the canvas DOM node and the `RendererEngine`
that owns it must outlive the surrounding UI, and the effect that
constructs the engine must run **exactly once** per real mount.

## Stable-mount rules

Apply all of these in any host component (the demo's
`stunner-demo/src/components/CanvasStage.tsx` is the reference
implementation):

1. **One engine per canvas, for the canvas's lifetime.** Construct
   `new RendererEngine(canvas, …)` inside a `useEffect(() => { … }, [])`
   with an **empty dependency array**. Do not include `rendererConfig`,
   scene options, the active example, or telemetry callbacks in the
   dependency list — those are pushed in via refs or imperative
   setters, never by re-running the effect.
2. **Always return a cleanup that fully disposes the engine.** Stop
   the rAF loop, dispose any example-owned controller (`dispose()` /
   `setOptions` patterns), and release renderer-owned GPU resources
   before the next effect run.
3. **Use a guard flag for async init.** Pattern: `let disposed = false;`
   captured by the effect; every `await` resolves with
   `if (disposed) return;` so a fast unmount/remount cannot race a
   half-initialized engine onto a stale canvas.
4. **Pipe live state through refs, not deps.** Keep mutable refs for
   the latest `rendererConfig`, callbacks, and scene options; read
   from the ref inside the frame hook. The effect that builds the
   engine never sees those values change.
5. **Memoize the canvas host.** Wrap the component that renders the
   `<canvas>` in `React.memo` (the demo does this on `CanvasStage`)
   and pass it stable props. A parent re-render that changes a prop
   identity will otherwise reconcile through the canvas subtree and
   may force a remount.
6. **Keep the canvas DOM node mounted across "scene" or "example"
   changes.** Switch examples by calling an imperative
   `setExample(nextExample)` on the host, not by unmounting the
   canvas component and mounting a different one. The engine and
   device persist; only example-owned scene state is rebuilt.
7. **Listen for `device-lost` invalidations and rebuild example
   state, not the engine.** See
   `renderer-lifecycle-and-notifications.md`. The engine recovers the
   `GPUDevice` itself; your job is to recreate example-owned GPU
   objects when the invalidation event fires with
   `requiresSceneReinit: true`.

## React `StrictMode`

`<React.StrictMode>` intentionally double-invokes effects in
development to surface unsafe lifecycles. With a WebGPU canvas this
manifests as:

- Mount → effect runs (engine A acquires the device and configures
  the canvas).
- Immediate cleanup → engine A is disposed.
- Mount again → effect runs (engine B acquires the device and
  reconfigures the same canvas).

If your cleanup is correct (rule 2 + rule 3), `StrictMode` is safe
and recommended — the second mount proves your teardown path works.
The demo's `stunner-demo/src/main.tsx` does **not** wrap `<App />`
in `StrictMode`; that is a deliberate choice for the showcase, not
a requirement. In a host app, keep `StrictMode` on and verify:

- No `Canvas already configured` warning on the second mount (cleanup
  must call the engine's dispose path before the second effect runs).
- Only one rAF loop is active after the dust settles (log frame
  counts in development if in doubt).
- `device-lost` is not fired during the StrictMode remount cycle on
  Chrome/Edge.

If you cannot make StrictMode pass cleanly, the bug is almost always
a missing cleanup, not a Stunner limitation.

## Bundler / framework guidance

### Vite

- HMR replaces React modules in place. The component that owns the
  `<canvas>` and the engine effect should live in a module that does
  **not** export anything else that the rest of the app imports
  frequently (so a content edit elsewhere does not invalidate the
  canvas module). Keep the canvas host in its own file (e.g.
  `components/CanvasStage.tsx`).
- For the engine module itself, accept that an HMR update of the host
  component will dispose and re-create the engine. This is the
  correct behavior in development and is identical to the StrictMode
  remount path. If a particular module is too disruptive to hot-swap
  (for example, a file that owns long-lived particle state),
  opt out of HMR for it:

  ```ts
  if (import.meta.hot) {
    import.meta.hot.invalidate(); // or: import.meta.hot.decline()
  }
  ```

  Use sparingly — full reload is heavier than a clean dispose/rebuild.
- Do not place the canvas inside a component that is re-keyed on
  route changes (see "React Router" below).

### Next.js (App Router and Pages Router)

- The canvas host must be a **client component**. Mark the file with
  `'use client'` at the top. WebGPU is browser-only and SSR will
  throw on `navigator.gpu`.
- Lazy-load with `next/dynamic` and `ssr: false` so the server build
  never touches the engine module:

  ```ts
  const CanvasStage = dynamic(() => import('@/components/CanvasStage'), {
    ssr: false,
  });
  ```

- App Router preserves client component instances across **soft
  navigations within the same layout**. Mount the canvas host inside
  a layout (`app/(viewer)/layout.tsx`) that wraps every route which
  should keep the canvas alive. Pages that change content around the
  canvas can update sibling slots without unmounting the layout
  child. If the canvas lives inside a `page.tsx` it will unmount on
  every route change.
- Hard navigations (different layout boundary, full reload, or
  `router.refresh()`) always rebuild the engine. Treat them as a
  cold start.
- Disable Next.js Fast Refresh's full-reload heuristic by keeping the
  canvas module's exports stable (default-export the component, do
  not co-export hooks or constants that the rest of the app imports).

### Remix / React Router (data routers)

- Wrap the canvas in a parent route component that is shared by every
  child route that should keep the canvas alive. Child route changes
  re-render outlets without unmounting the parent.
- Avoid passing the route's `key` (e.g. `useLocation().pathname`)
  into the canvas component or any of its ancestors. A changed `key`
  is a remount.

### TanStack Router / generic SPA routers

- Same rule as Remix: hoist the canvas above the routed outlet.
- If the router supports a "persistent" or "outlet portal" mode, use
  it for the canvas host.

### Astro / MPA frameworks

- WebGPU cannot persist across full-page navigations. Either keep the
  experience on a single page and route inside it (SPA-style), or
  accept a cold engine boot per page. There is no Stunner-side
  workaround for a true MPA navigation.

## Diagnostic checklist

When the canvas appears to "reload" or the device is lost
unexpectedly, walk this list before filing a bug:

1. Add a `console.count('engine ctor')` next to
   `new RendererEngine(...)`. The count must increment **once** per
   intended mount (twice in StrictMode dev, once in production).
2. Add a `console.count('engine dispose')` in the cleanup. Counts
   must match the constructor count.
3. Verify the engine effect's dependency array is `[]`. Anything
   else is the bug.
4. Verify no ancestor of the canvas changes `key` between renders.
5. Verify the canvas component is `React.memo`-wrapped and that its
   props are stable (callbacks via `useCallback`, objects via
   `useMemo`).
6. In Next.js, verify the canvas is rendered from a layout, not a
   page, for any route group that needs persistence.
7. Check the `RendererEngine` invalidation event log
   (`renderer-lifecycle-and-notifications.md`). A `device-lost`
   event with `requiresSceneReinit: true` means the device legitimately
   went away; the engine will rebuild it and your example must
   recreate its GPU resources. That is **not** a remount bug.

## Source-of-truth references

- `stunner-demo/src/components/CanvasStage.tsx` — canonical
  empty-deps engine effect with a `disposed` guard and ref-driven
  config/options updates.
- `stunner-demo/src/main.tsx` — minimal root render (no StrictMode in
  the demo; StrictMode is supported in host apps when teardown is
  correct).
- `packages/stunner-core/src/renderer/RendererEngine.ts` — engine
  constructor, dispose surface, and `RendererInvalidationEvent`.
- `packages/stunner-core/documentation/renderer-lifecycle-and-notifications.md`
  — invalidation events including `device-lost`.
