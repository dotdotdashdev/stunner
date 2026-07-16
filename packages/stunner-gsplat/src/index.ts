// @dotdotdash/stunner-gsplat — 3D Gaussian Splat (SOG) rendering addon for
// Stunner. Follows the same addon shape as @dotdotdash/stunner-usd/-draco:
// a format-specific loader (`sog/`), the GPU stage that renders the decoded
// result (`renderer/`), a small container-format utility (`container/`),
// and a thin public object wrapper (`GSplatObject`).

export const STUNNER_GSPLAT_VERSION = '0.3.3';

export { GSplatObject } from './GSplatObject';
export { loadSogFromUrl, type GSplatLoadResult } from './sog/SogLoader';
export { loadPlyFromUrl, type GSplatRawLoadResult } from './ply/PlyLoader';
export { createGSplatWebGpuStage, type GSplatWebGpuStage } from './renderer/GSplatRenderer';
export type { GSplatBuffers } from './renderer/GSplatBuffers';
