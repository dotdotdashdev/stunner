# Minimal React host and HUD

Use in a client component with React 19 and matching versions of `@dotdotdash/stunner-core` and `@dotdotdash/stunner-react`. Pass in a lit `RenderScene` such as the box from the core README. Keep the host mounted while replacing `scene`. For an SSR framework, load this module in its browser-only boundary.

If TypeScript reports `TS2307` on Stunner's deep core imports with the `0.4.3` packages, add this mapping to the app's `tsconfig.json` (relative to that config, assuming npm's default install layout). The mapping covers the TypeScript declarations in the source-only package; Vite can resolve the imports at build time without an alias.

```json
{
  "compilerOptions": {
    "paths": {
      "@dotdotdash/stunner-core/*": ["./node_modules/@dotdotdash/stunner-core/src/*"]
    }
  }
}
```

```tsx
import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  RendererEngine,
  STUNNER_VERSION,
  createRendererConfig,
  type RenderScene,
} from '@dotdotdash/stunner-core';
import { RendererHud, type PerformanceTelemetry } from '@dotdotdash/stunner-react';

const initialTelemetry: PerformanceTelemetry = {
  fps: 0,
  presentedFps: 0,
  frameIntervalMs: 0,
  frameTimeMs: 0,
  gpuFrameTimeMs: 0,
  cpuUsagePercent: null,
  cpuMemoryMb: null,
  gpuUsagePercent: null,
  gpuMemoryMb: null,
  canvasWidthPx: null,
  canvasHeightPx: null,
};

export function StunnerView({ scene }: { scene: RenderScene }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<RendererEngine | null>(null);
  const [camera] = useState(() => {
    const view = new Camera({ location: [2, 1.5, 4] });
    view.lookAt([0, 0, 0]);
    return view;
  });
  const [config, setConfig] = useState(() => createRendererConfig('medium'));
  const [telemetry, setTelemetry] = useState(initialTelemetry);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new RendererEngine(canvas, undefined, camera);
    engineRef.current = engine;
    let disposed = false;

    // Strict Mode may clean up this effect before the microtask starts.
    void Promise.resolve().then(async () => {
      if (disposed) return;
      try {
        await engine.start();
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
        engine.dispose();
        return;
      }
      if (disposed) engine.dispose();
    });

    const timer = window.setInterval(() => {
      const metrics = engine.getLatestFrameMetrics();
      if (!metrics) return;
      const { frameIntervalMs, frameTimeMs, gpuFrameTimeMs } = metrics;
      setTelemetry({
        ...initialTelemetry,
        frameIntervalMs,
        frameTimeMs,
        gpuFrameTimeMs,
        fps: frameIntervalMs > 0 ? 1000 / frameIntervalMs : 0,
        presentedFps: frameIntervalMs > 0 ? 1000 / Math.max(frameIntervalMs, gpuFrameTimeMs) : 0,
        canvasWidthPx: canvas.width,
        canvasHeightPx: canvas.height,
      });
    }, 250);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      engineRef.current = null;
      engine.dispose();
    };
  }, [camera]);

  useEffect(() => { engineRef.current?.setScene(scene); }, [scene]);
  useEffect(() => { engineRef.current?.updateConfig(config); }, [config]);

  return (
    <>
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: 400 }} />
      {error && <p role="alert">Could not start Stunner: {error}</p>}
      <RendererHud
        perfTelemetry={telemetry}
        cameraTelemetry={{
          location: camera.getLocation(),
          forward: camera.forwardDir(),
          fovDegrees: camera.getFovYRadians() * 180 / Math.PI,
          positionInterpolationSpeed: camera.getPositionInterpolationSpeed(),
          forwardInterpolationSpeed: camera.getForwardInterpolationSpeed(),
          positionInterpolationDistanceThreshold: camera.getPositionInterpolationDistanceThreshold(),
          forwardInterpolationDistanceThreshold: camera.getForwardInterpolationDistanceThreshold(),
        }}
        onRendererConfigChange={setConfig}
        version={STUNNER_VERSION}
      />
    </>
  );
}
```

The HUD handles its own settings file picker and export controls. To include camera settings in that round trip, implement `getCurrentCamera` and `onCameraChange` as described in `stunner-react-renderer-hud-integration.md`. When adding controls or loaders, dispose their scene resources separately from the renderer and ignore stale async scene results.
