# Math Library

Agent target: use the public math helpers for transforms, vector math, and simple interpolation in examples, tooling, and procedural scene authoring.

## Source of truth

- `packages/stunner-core/src/math/Math.ts`
- `packages/stunner-core/src/math/Matrix.ts`
- `packages/stunner-core/src/math/Vector.ts`
- `packages/stunner-core/src/math/Ray.ts`
- `packages/stunner-core/src/index.ts`

## Public surface

The math helpers are exported from the package root and are intended as small, dependency-free building blocks for app code and example authors.

### Scalar helpers

- `clamp01(value)` — clamp a scalar into `[0, 1]`.
- `hash(x, z)` — cheap deterministic pseudo-random value for procedural content.
- `lerp(a, b, t)` — linear interpolation.

### Vector helpers

The vector helpers operate on `Vec3` tuples (`[x, y, z]`):

- `normalize(v)` — return a unit vector or `[0, 0, 0]` for degenerate input.
- `dot(a, b)` — dot product.
- `cross(a, b)` — cross product.
- `scale(v, s)` — multiply by a scalar.
- `add(a, b)` — component-wise add.
- `subtract(a, b)` — component-wise subtraction.

### Matrix helpers

The matrix helpers use a column-major `Float32Array`-backed `Mat4`.

- `mat4Identity()` — identity matrix.
- `mat4Translation(x, y, z)` — translation matrix.
- `mat4Scale(sx, sy, sz)` — non-uniform scale.
- `mat4RotationX(radians)`, `mat4RotationY(radians)`, `mat4RotationZ(radians)` — axis-aligned rotations.
- `mat4Multiply(a, b)` — return a new matrix product.
- `multiplyMat4(out, a, b)` — write a matrix product into an existing buffer.
- `transformPointMat4(matrix, point)` — transform a point and return `[x, y, z, w]`.
- `rotateVec3ByMat4(matrix, vector)` — rotate a direction vector by a matrix, ignoring translation.

### Ray helpers

- `Ray3` — `{ origin: Vec3; direction: Vec3 }` for ray/mesh intersection code.

## Typical usage

```ts
import {
  mat4Multiply,
  mat4RotationY,
  mat4Translation,
  normalize,
  type RenderScene,
} from '@dotdotdash/stunner-core';

const transform = mat4Multiply(
  mat4Translation(0, 1.2, -8),
  mat4RotationY(Math.PI / 4),
);

const forward = normalize([0, 0, 1]);
```

## Notes

- These helpers are small and explicit; they are not a replacement for a full general-purpose math engine.
- Matrix helpers are written for the renderer's expected transform layout and are suitable for authoring procedural meshes, picking rays, and simple scene setup.
- For procedural content that needs many transforms or more advanced algebra, compose these helpers with the rest of the engine API rather than introducing a second math stack.
