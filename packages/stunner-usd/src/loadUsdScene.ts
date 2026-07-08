// Top-level USD loader API. Convenience wrappers around `openStage` +
// `buildRenderScene` for the demo (and other consumers).

import type { Camera, RenderScene } from '@dotdotdash/stunner-core';
import { openStage, type StageOpenOptions, type Stage } from './Stage';
import {
  buildRenderScene,
  type BuildSceneOptions,
  type SkelData,
} from './schema';
import { AssetResolver } from './resolver';

export type LoadUsdSceneOptions = StageOpenOptions & BuildSceneOptions;

export type UsdLoadResult = {
  scene: RenderScene;
  cameras: Array<{ name: string; primPath: string; camera: Camera }>;
  skeletons: SkelData[];
  stage: Stage;
  warnings: string[];
};

/** Load a USD asset (USDA / USDC / USDZ) by URL → `RenderScene` + cameras. */
export const loadUsdSceneFromUrl = async (
  url: string,
  options: LoadUsdSceneOptions = {},
): Promise<UsdLoadResult> => {
  const stage = await openStage(url, options);
  const built = buildRenderScene(stage, options);
  return {
    scene: built.scene,
    cameras: built.cameras,
    skeletons: built.skeletons,
    warnings: built.warnings,
    stage,
  };
};

/**
 * Load a USD asset from raw bytes already in memory. The caller supplies a
 * synthetic URI used as the stage's identifier (controls relative-path
 * resolution).
 */
export const loadUsdSceneFromArrayBuffer = async (
  bytes: Uint8Array,
  uri: string,
  options: LoadUsdSceneOptions = {},
): Promise<UsdLoadResult> => {
  const fetcher = options.fetcher ?? (async (target: string): Promise<Uint8Array> => {
    if (target === uri) return bytes;
    throw new Error(`loadUsdSceneFromArrayBuffer: no fetcher configured for '${target}'`);
  });
  const resolver = options.resolver ?? new AssetResolver({ fetcher });
  return loadUsdSceneFromUrl(uri, { ...options, resolver });
};
