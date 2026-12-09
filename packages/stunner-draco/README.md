# @dotdotdash/stunner-draco

Draco-compressed glTF loader addon for [@dotdotdash/stunner-core](https://www.npmjs.com/package/@dotdotdash/stunner-core).
Decodes `.glb` / `.gltf` files that use the `KHR_draco_mesh_compression` extension
and returns meshes and a texture library for your `RenderScene`.

## Install

```bash
npm install @dotdotdash/stunner-draco @dotdotdash/stunner-core @gltf-transform/core @gltf-transform/extensions draco3dgltf
```

Peer dependencies: `@dotdotdash/stunner-core ^0.5.0`, `@gltf-transform/core ^4.5.1`,
`@gltf-transform/extensions ^4.5.1`, `draco3dgltf ^1.5.9`.

## Usage

```ts
import { loadDracoGltfSceneFromUrl } from '@dotdotdash/stunner-draco';

const model = await loadDracoGltfSceneFromUrl('/models/compressed.glb');
engine.setScene({ meshes: model.meshes, textureLibrary: model.textureLibrary, lights: [] });
```

Call `model.dispose()` after removing the imported meshes from the renderer. For animation and loader selection, see [the `stunner-load-assets` skill](https://github.com/dotdotdashdev/stunner/tree/main/.agents/skills/stunner-load-assets) and [its install instructions](https://github.com/dotdotdashdev/stunner#agent-skills).

## Vite configuration

```ts
// vite.config.ts
import path from 'node:path';

export default {
  resolve: {
    alias: {
      '@dotdotdash/stunner-core': path.resolve('./node_modules/@dotdotdash/stunner-core/src'),
      '@dotdotdash/stunner-draco': path.resolve('./node_modules/@dotdotdash/stunner-draco/src/index.ts'),
    },
  },
};
```

## License

MIT
