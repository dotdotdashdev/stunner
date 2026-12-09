import {
  Camera,
  RendererEngine,
  createDefaultMaterial,
  createPlane,
  createRendererConfig,
  type RenderScene,
} from '@dotdotdash/stunner-core';
import { CAPACITY, STAGE_NAME, createFountain } from './fountain';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const count = document.querySelector<HTMLSelectElement>('#count')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;
const reset = document.querySelector<HTMLButtonElement>('#reset')!;
const metrics = document.querySelector<HTMLParagraphElement>('#metrics')!;
const error = document.querySelector<HTMLParagraphElement>('#error')!;

const listeners = new AbortController();
const signal = listeners.signal;
const camera = new Camera({ location: [8, 6, 13] });
camera.lookAt([0, 1.7, 0]);
camera.snapToTarget();

const scene: RenderScene = {
  meshes: [{
    geometry: createPlane({ width: 22, depth: 22 }),
    material: createDefaultMaterial({ baseColor: [0.16, 0.2, 0.24, 1], roughness: 0.94 }),
  }],
  lights: [{
    id: 1,
    type: 'directional',
    direction: [-0.5, -1, -0.5],
    color: [1, 1, 1],
    intensity: 3,
    castsShadows: false,
    shadowIndex: -1,
  }],
  instancedMeshes: [],
};

let fountain: ReturnType<typeof createFountain> | undefined;
let particleCount = 10_000;
let paused = false;
let disposed = false;
let lastStats = -Infinity;

function releaseFountain() {
  fountain?.dispose();
  fountain = undefined;
  scene.instancedMeshes = [];
}

const engine = new RendererEngine(canvas, createRendererConfig('low', {
  shadows: { enabled: false },
  visibility: { frustumCullingEnabled: true },
}), camera, {
  webGpuStageFailurePolicy: 'fail-fast',
  webGpuWarnOnExternalLayoutMismatch: true,
  webGpuStages: [{
    name: STAGE_NAME,
    injectionPoint: 'pre-scene',
    execute: (context) => fountain?.step(context, paused),
  }],
  onRendererInvalidated(event) {
    if (event.requiresSceneReinit) {
      releaseFountain();
      lastStats = -Infinity;
    }
  },
  frameHooks: {
    beforeFrame({ device }) {
      if (!device || disposed) return;
      if (!fountain || fountain.device !== device) {
        releaseFountain();
        fountain = createFountain(device, particleCount);
        scene.instancedMeshes = [fountain.mesh];
        engine.setScene(scene);
      }
      fountain.setCount(particleCount);
    },
    afterFrame({ timeSeconds }) {
      if (timeSeconds - lastStats < 0.4) return;
      lastStats = timeSeconds;
      const frame = engine.getLatestFrameMetrics();
      if (!frame) return;
      const stage = frame.passTimings.find(({ passName }) => passName === `stage:pre-scene:${STAGE_NAME}`);
      const stageCpu = paused || !stage ? '—' : `${stage.cpuTimeMs.toFixed(2)} ms`;
      const queue = frame.gpuFrameTimeMs > 0 ? `${frame.gpuFrameTimeMs.toFixed(1)} ms` : '—';
      const steps = fountain?.stepsSinceReset ?? 0;
      metrics.textContent = `${particleCount.toLocaleString()} particles · Simulation steps ${steps.toLocaleString()} · Frame interval ${frame.frameIntervalMs.toFixed(1)} ms · Stage CPU ${stageCpu} · GPU queue ${queue}`;
    },
  },
});

count.addEventListener('change', () => {
  const next = Number(count.value);
  if (next === 10_000 || next === 50_000 || next === CAPACITY) particleCount = next;
}, { signal });
pause.addEventListener('click', () => {
  paused = !paused;
  pause.setAttribute('aria-pressed', String(paused));
  pause.textContent = paused ? 'Resume' : 'Pause';
}, { signal });
reset.addEventListener('click', () => fountain?.reset(), { signal });

function dispose() {
  disposed = true;
  listeners.abort();
  engine.dispose();
  releaseFountain();
}

window.addEventListener('pagehide', (event) => {
  if (!event.persisted) dispose();
}, { signal });

engine.setScene(scene);
try {
  await engine.start();
  if (disposed) engine.dispose();
} catch (cause) {
  if (!disposed) {
    error.textContent = `Could not start Stunner: ${cause instanceof Error ? cause.message : String(cause)}`;
    error.hidden = false;
  }
  dispose();
}
