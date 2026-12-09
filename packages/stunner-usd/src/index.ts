// @dotdotdash/stunner-usd — Universal Scene Description (USD/USDZ) loader for Stunner.
//
// Public API is built up across Phases A–E of USD-PACKAGE-PLAN.md. Phase A
// exposes the layer-format readers (USDA / USDC / USDZ) and asset resolver.
// Subsequent phases will add scene composition and the GLTF-style scene
// translator.

export const STUNNER_USD_VERSION = '0.5.0';

export * from './model';
export * from './usda';
export * from './usdc';
export * from './usdz';
export * from './resolver';
export * from './loadLayer';
export * from './compose';
export * from './resolve';
export * from './schema';
export { Stage, openStage, type StageOpenOptions } from './Stage';
export {
  loadUsdSceneFromUrl,
  loadUsdSceneFromArrayBuffer,
  type LoadUsdSceneOptions,
  type UsdLoadResult,
} from './loadUsdScene';
