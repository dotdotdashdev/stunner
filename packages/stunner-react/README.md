# @stunner/react

React bindings for [@stunner/core](https://www.npmjs.com/package/@stunner/core).
Provides a ready-made `<RendererHud>` overlay component with a collapsible
settings panel (render quality, post-processing toggles, performance telemetry)
and an ergonomic settings I/O API.

## Install

```bash
npm install @stunner/react @stunner/core
```

Peer dependencies: `@stunner/core ^0.2.7`, `react ^19.0.0`.

## Usage

```tsx
import { RendererHud } from '@stunner/react';
import { RendererEngine } from '@stunner/core';

function App() {
  const engineRef = useRef<RendererEngine | null>(null);

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh' }}>
      <canvas ref={/* attach engine to canvas */} style={{ width: '100%', height: '100%' }} />
      <RendererHud engine={engineRef.current} />
    </div>
  );
}
```

## Vite configuration

Add aliases for both packages:

```ts
// vite.config.ts
import path from 'node:path';

export default {
  resolve: {
    alias: {
      '@stunner/core': path.resolve('./node_modules/@stunner/core/src'),
      '@stunner/react': path.resolve('./node_modules/@stunner/react/src/index.ts'),
    },
    dedupe: ['react', 'react-dom'],
  },
};
```

## License

MIT
