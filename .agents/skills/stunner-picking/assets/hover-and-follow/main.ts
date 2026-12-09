import {
  Camera,
  RendererEngine,
  createBox,
  createDefaultMaterial,
  createPlane,
  createRendererConfig,
  mat4Translation,
  transformPointMat4,
  type Mat4,
  type Ray3,
  type RenderScene,
  type Vec3,
} from '@dotdotdash/stunner-core';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const bubble = document.querySelector<HTMLDivElement>('#bubble')!;
const bubbleText = bubble.querySelector('span')!;
const strictHover = document.querySelector<HTMLInputElement>('#strict-hover')!;
const orbit = document.querySelector<HTMLInputElement>('#orbit')!;
const pauseMotion = document.querySelector<HTMLInputElement>('#pause-motion')!;
const pinnedSelect = document.querySelector<HTMLSelectElement>('#pinned')!;
const error = document.querySelector<HTMLParagraphElement>('#error')!;

const width = 0.9;
const height = 1.65;
const halfSize: Vec3 = [width / 2, height / 2, width / 2];
const labelAnchor: Vec3 = [0, height / 2 + 0.18, 0];
const instances = [
  { id: 'a', label: 'Hello from Model A!', transform: mat4Translation(-1.55, halfSize[1], 0.52) },
  { id: 'b', label: 'Hello from Model B!', transform: mat4Translation(1.55, halfSize[1], -0.52) },
] as const;
type InstanceId = (typeof instances)[number]['id'];
type Pointer = { clientX: number; clientY: number };

const scene: RenderScene = {
  meshes: [{
    geometry: createPlane({ width: 16, depth: 16 }),
    material: createDefaultMaterial({ baseColor: [0.18, 0.21, 0.24, 1], roughness: 0.95 }),
  }],
  instancedMeshes: [{
    geometry: createBox({ width, height, depth: width }),
    material: createDefaultMaterial({ baseColor: [0.22, 0.62, 0.86, 1] }),
    // No version stamp: Stunner uploads these in-place changes each frame.
    instanceTransforms: instances.map((instance) => instance.transform),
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
};

const camera = new Camera({ location: [0, 3, 7] });
camera.lookAt([0, 0.85, 0]);
camera.snapToTarget();

let hoverId: InstanceId | null = null;
let pinnedId: InstanceId | null = null;
let lastPointer: Pointer | null = null;
let motionTime = 0;
let cameraAngle = 0;
let disposed = false;

function hitBox(ray: Ray3, transform: Mat4): number | null {
  let near = -Infinity;
  let far = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const min = transform[12 + axis] - halfSize[axis];
    const max = transform[12 + axis] + halfSize[axis];
    const origin = ray.origin[axis];
    const direction = ray.direction[axis];
    if (Math.abs(direction) < 1e-8) {
      if (origin < min || origin > max) return null;
      continue;
    }
    const first = (min - origin) / direction;
    const second = (max - origin) / direction;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (near > far) return null;
  }
  if (far <= 0) return null;
  return near > 0 ? near : far;
}

function pick(pointer: Pointer, rect: DOMRect): InstanceId | null {
  const x = pointer.clientX - rect.left;
  const y = pointer.clientY - rect.top;
  if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
  const ray = camera.rayFromViewport(x, y, rect.width, rect.height);
  if (!ray) return null;

  let nearest = Infinity;
  let picked: InstanceId | null = null;
  for (const instance of instances) {
    const distance = hitBox(ray, instance.transform);
    if (distance !== null && distance < nearest) {
      nearest = distance;
      picked = instance.id;
    }
  }
  return picked;
}

function followLabel(rect: DOMRect) {
  const instance = instances.find(({ id }) => id === (pinnedId ?? hoverId));
  if (!instance) {
    bubble.hidden = true;
    return;
  }

  const [x, y, z] = transformPointMat4(instance.transform, labelAnchor);
  const [left, top] = camera.projectWorldToViewport([x, y, z], rect.width, rect.height);
  if (!Number.isFinite(left) || !Number.isFinite(top)) {
    bubble.hidden = true;
    return;
  }

  if (bubbleText.textContent !== instance.label) bubbleText.textContent = instance.label;
  bubble.style.transform = `translate(${left}px, ${top}px)`;
  bubble.hidden = false;
}

function pin(id: InstanceId | null) {
  pinnedId = id;
  hoverId = null;
  lastPointer = null;
  pinnedSelect.value = id ?? '';
  followLabel(canvas.getBoundingClientRect());
}

const listeners = new AbortController();
const signal = listeners.signal;
canvas.addEventListener('pointermove', (event) => {
  if (pinnedId || event.pointerType === 'touch') return;
  const rect = canvas.getBoundingClientRect();
  lastPointer = { clientX: event.clientX, clientY: event.clientY };
  hoverId = pick(lastPointer, rect);
  followLabel(rect);
}, { signal, passive: true });
canvas.addEventListener('pointerleave', () => {
  lastPointer = null;
  hoverId = null;
  if (!pinnedId) bubble.hidden = true;
}, { signal });
canvas.addEventListener('click', (event) => {
  pin(pick(event, canvas.getBoundingClientRect()));
}, { signal });
pinnedSelect.addEventListener('change', () => {
  pin(instances.find(({ id }) => id === pinnedSelect.value)?.id ?? null);
}, { signal });
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') pin(null);
}, { signal });

const engine = new RendererEngine(canvas, createRendererConfig('medium'), camera, {
  frameHooks: {
    beforeFrame({ deltaTimeMs }) {
      const dt = deltaTimeMs / 1000;
      if (!pauseMotion.checked) motionTime += dt;
      const offset = Math.cos(motionTime * 0.72) * 1.55;
      instances[0].transform[12] = -offset;
      instances[1].transform[12] = offset;
      if (orbit.checked) {
        cameraAngle += dt * 0.48;
        camera.setLocation([7 * Math.sin(cameraAngle), 3, 7 * Math.cos(cameraAngle)]);
        camera.lookAt([0, 0.85, 0]);
        camera.snapToTarget();
      }
    },
    afterFrame() {
      if (!pinnedId && !hoverId && !(strictHover.checked && lastPointer)) return;
      const rect = canvas.getBoundingClientRect();
      if (strictHover.checked && lastPointer && !pinnedId) hoverId = pick(lastPointer, rect);
      followLabel(rect);
    },
  },
});
engine.setScene(scene);

function dispose() {
  disposed = true;
  listeners.abort();
  bubble.hidden = true;
  engine.dispose();
}

window.addEventListener('pagehide', (event) => {
  if (!event.persisted) dispose();
}, { signal });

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
