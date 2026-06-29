import { createDefaultMaterial } from '../renderer/mesh/MaterialTypes';
import type { PbrMaterial } from '../renderer/mesh/MaterialTypes';

export type DynamicTextureMaterialOptions = {
  /** Registry id of the dynamic texture in `RenderScene.dynamicTextures`. */
  textureId: string;
  /** Material name used for debugging. Defaults to `dynamic:<textureId>`. */
  name?: string;
  /**
   * Which PBR slots to bind the dynamic texture to.
   *
   * - `'baseColor'` — lit path; texture is multiplied by lighting. Good for
   *   panels that should receive shadows/reflections.
   * - `'emissive'` — unlit, HDR path; feeds bloom. Good for glowing screens
   *   or labels that should be self-luminous.
   *
   * Defaults to `['baseColor']`. Pass both for a lit + glowing look.
   */
  slots?: Array<'baseColor' | 'emissive'>;
  /**
   * Enable premultiplied-alpha blending so the panel composites correctly
   * over the scene without dark fringes. Defaults to `true`.
   */
  transparent?: boolean;
  /**
   * Emissive intensity multiplier. Only relevant when `'emissive'` is in
   * `slots`. Defaults to 1.
   */
  emissiveIntensity?: number;
};

/**
 * Build a `PbrMaterial` that samples a dynamic texture id on the chosen PBR
 * slots.
 *
 * @example
 * ```ts
 * const mat = createDynamicTextureMaterial({
 *   textureId: 'myCanvas',
 *   slots: ['baseColor', 'emissive'],
 *   emissiveIntensity: 1.2,
 * });
 * ```
 */
export function createDynamicTextureMaterial(opts: DynamicTextureMaterialOptions): PbrMaterial {
  const slots = opts.slots ?? ['baseColor'];
  const base = createDefaultMaterial({ name: opts.name ?? `dynamic:${opts.textureId}` });
  const textureIds: NonNullable<PbrMaterial['textureIds']> = { ...(base.textureIds ?? {}) };
  for (const slot of slots) {
    textureIds[slot] = opts.textureId;
  }
  return {
    ...base,
    transparent: opts.transparent ?? true,
    emissive: slots.includes('emissive') ? [1, 1, 1] : base.emissive,
    emissiveIntensity: slots.includes('emissive')
      ? (opts.emissiveIntensity ?? 1)
      : base.emissiveIntensity,
    textureIds,
  };
}
