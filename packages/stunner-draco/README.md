# @stunner/draco

Draco-compressed glTF loader addon for [@stunner/core](https://www.npmjs.com/package/@stunner/core).
Decodes `.glb` / `.gltf` files that use the `KHR_draco_mesh_compression` extension
and returns a `RenderScene` ready for `engine.setScene()`.

## Install

```bash
npm install @stunner/draco @stunner/core @gltf-transform/core @gltf-transform/extensions draco3dgltf
```

Peer dependencies: `@stunner/core ^0.2.7`, `@gltf-transform/core ^4.2.1`,
`@gltf-transform/extensions ^4.2.1`, `draco3dgltf ^1.5.7`.

## Usage

```ts
import { loadDracoGltf } from '@stunner/draco';

const scene = await loadDracoGltf('/models/compressed.glb');
engine.setScene(scene);
```

## Vite configuration

```ts
// vite.config.ts
import path from 'node:path';

export default {
  resolve: {
    alias: {
      '@stunner/core': path.resolve('./node_modules/@stunner/core/src'),
      '@stunner/draco': path.resolve('./node_modules/@stunner/draco/src/index.ts'),
    },
  },
};
```

## License

MIT
