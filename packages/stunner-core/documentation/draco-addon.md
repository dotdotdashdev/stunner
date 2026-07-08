# Draco Add-on (`@dotdotdash/stunner-draco`)

Agent target: load Draco-compressed assets (GLB or JSON glTF with external Draco buffers) into standard Stunner `SceneMeshInstance[]` output via an optional add-on package.

## Package location

- `packages/stunner-draco/`

## Source of truth

- `packages/stunner-draco/src/index.ts`
- Core mesh loader consumed by add-on:
  - `packages/stunner-core/src/renderer/mesh/GltfLoader.ts`

## Why this package exists

Core loader currently rejects `KHR_draco_mesh_compression` payloads directly.

`@dotdotdash/stunner-draco` is an optional adapter that:

1. decodes Draco-compressed GLB data or URL-resolved JSON glTF assets,
2. strips Draco extension requirements from serialized output,
3. forwards the decoded payload into the existing core glTF loader.

This keeps core runtime lean while enabling Draco support when needed.

## Public API

- `decodeDracoGlbToArrayBuffer(source)`
  - Input: Draco-compressed GLB `ArrayBuffer`
  - Output: decoded non-Draco GLB `ArrayBuffer`
- `decodeDracoGltfFromUrlToArrayBuffer(url)`
  - Input: URL to Draco-compressed GLB or JSON glTF asset
  - Output: decoded non-Draco GLB `ArrayBuffer`
- `loadDracoGltfSceneFromArrayBuffer(source, options?)`
  - Input: Draco GLB `ArrayBuffer`
  - Output: `GltfLoadResult` compatible with core scene ingestion
- `loadDracoGltfSceneFromUrl(url)`
  - Decodes URL asset (GLB or JSON glTF + external buffers), then loads via core path

## Usage example

```ts
import { loadDracoGltfSceneFromUrl } from '@dotdotdash/stunner-draco';

const result = await loadDracoGltfSceneFromUrl('/models/draco-scene.glb');

applyScene({
  meshes: result.meshes,
  textureLibrary: result.textureLibrary,
  lights: [],
});
```

## Input support notes

- URL helper supports Draco-compressed **GLB** and **JSON glTF with external buffers**.
- ArrayBuffer helper currently enforces GLB input.

## Operational guidance for agents

- Prefer `loadDracoGltfSceneFromUrl` for convenience in app-level code.
- Use `loadDracoGltfSceneFromArrayBuffer` when asset bytes are already managed by an external cache/streaming system.
- Always call `result.dispose()` when unloading scene assets, same as core glTF loader usage.
