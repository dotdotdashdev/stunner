// Walk a UsdShade material graph from its surface terminal upstream and
// produce a `PbrMaterial` plus a list of texture URIs to register in the
// scene's `textureLibrary`.
//
// Two front-ends are recognised in v1:
//   - UsdPreviewSurface (`info:id = 'UsdPreviewSurface'`)
//   - MaterialX standard_surface (`info:id = 'ND_standard_surface_surfaceshader'`
//     and friends; subset translation only).
//
// Anything else falls back to `createDefaultMaterial` and emits a warning.

import type { Stage } from '../../Stage';
import type { ComposedPrim, ComposedProperty } from '../../compose/PrimIndex';
import type { PbrMaterial, TextureSlot, TextureSampler } from '@dotdotdash/stunner-core';
import { createDefaultMaterial } from '@dotdotdash/stunner-core';
import {
  asAssetPath,
  asNumber,
  asString,
  asTuple,
  asVec3,
  asVec4,
  getAttr,
} from '../Values';

export type ShadeConvertResult = {
  material: PbrMaterial;
  /** URI → textureId pairs to register in `RenderScene.textureLibrary`. */
  textures: Array<{ id: string; uri: string }>;
  warnings: string[];
};

const findShader = (stage: Stage, materialPrim: ComposedPrim, terminal: 'surface' | 'displacement' | 'volume' = 'surface'): ComposedPrim | undefined => {
  // Prefer the universal terminal `outputs:surface`, then `outputs:mtlx:surface`.
  const candidates = [`outputs:${terminal}`, `outputs:mtlx:${terminal}`, `outputs:ri:${terminal}`];
  for (const out of candidates) {
    const prop = materialPrim.properties.get(out);
    if (!prop || prop.kind !== 'attribute') continue;
    const conn = prop.connections;
    if (!conn || conn.length === 0) continue;
    // Connection target like '/Mat/Surface.outputs:surface'
    const target = conn[0]!;
    const dot = target.lastIndexOf('.');
    const primPath = dot >= 0 ? target.slice(0, dot) : target;
    const shader = stage.getPrim(primPath);
    if (shader) return shader;
  }
  return undefined;
};

/**
 * Resolve a shader input value: either a literal default, or follow
 * `attr.connect = </path/to/Source.outputs:value>` to its driver. Returns
 * `{ source: 'literal' | 'connection', value? , sourcePrim?, sourceOutput? }`.
 */
type ShaderInput =
  | { source: 'missing' }
  | { source: 'literal'; value: unknown; rawProp: ComposedProperty }
  | { source: 'connection'; sourcePrim: ComposedPrim; sourceOutput: string };

const readInput = (
  stage: Stage,
  shader: ComposedPrim,
  inputName: string,
): ShaderInput => {
  const prop = shader.properties.get(inputName);
  if (!prop || prop.kind !== 'attribute') return { source: 'missing' };
  if (prop.connections && prop.connections.length > 0) {
    const target = prop.connections[0]!;
    const dot = target.lastIndexOf('.');
    const primPath = dot >= 0 ? target.slice(0, dot) : target;
    const out = dot >= 0 ? target.slice(dot + 1) : '';
    const sp = stage.getPrim(primPath);
    if (sp) return { source: 'connection', sourcePrim: sp, sourceOutput: out };
  }
  if (prop.defaultValue !== undefined || (prop.timeSamples && prop.timeSamples.length > 0)) {
    const v = stage.resolveAttribute(shader.path, inputName);
    return { source: 'literal', value: v, rawProp: prop };
  }
  return { source: 'missing' };
};

const shaderId = (shader: ComposedPrim): string | undefined => {
  const p = shader.properties.get('info:id');
  if (!p || p.kind !== 'attribute' || p.defaultValue === undefined) return undefined;
  return asString(p.defaultValue);
};

const wrapToken = (s?: string): TextureSampler['wrapS'] => {
  switch (s) {
    case 'repeat': return 'repeat';
    case 'clamp': return 'clamp';
    case 'mirror': return 'mirror';
    case 'black': return 'clamp';
    case 'useMetadata': return 'repeat';
    default: return 'repeat';
  }
};

/** Trace an input back through UsdTransform2d / UsdPrimvarReader / UsdUVTexture chains. */
type TextureTrace = {
  uri?: string;
  uvSet: 0 | 1;
  scale: [number, number];
  offset: [number, number];
  rotationRad: number;
  wrapS?: string;
  wrapT?: string;
  /** Either RGB or scalar tap on the texture output (`rgb`, `r`, `g`, `b`, `a`). */
  tap?: string;
  sourceColorSpace?: 'auto' | 'sRGB' | 'raw';
  fallback?: number[];
};

const traceTexture = (
  stage: Stage,
  inp: ShaderInput,
  warnings: string[],
): TextureTrace | undefined => {
  if (inp.source !== 'connection') return undefined;
  const sourcePrim = inp.sourcePrim;
  const id = shaderId(sourcePrim);
  if (id === 'UsdUVTexture') {
    const fileVal = getAttr(stage, sourcePrim, 'inputs:file');
    const file = asAssetPath(fileVal);
    const wrapS = asString(getAttr(stage, sourcePrim, 'inputs:wrapS'));
    const wrapT = asString(getAttr(stage, sourcePrim, 'inputs:wrapT'));
    const fallback = asTuple(getAttr(stage, sourcePrim, 'inputs:fallback'));
    const colorSpace = (() => {
      const p = sourcePrim.properties.get('inputs:file');
      if (!p) return undefined;
      for (const op of p.opinions) {
        const m = (op.spec as { metadata?: Record<string, { type: string; value: unknown }> }).metadata;
        const cs = m?.colorSpace;
        if (cs && typeof cs.value === 'string') return cs.value;
      }
      return undefined;
    })();
    // Trace UV input → UsdTransform2d / PrimvarReader.
    const uvIn = readInput(stage, sourcePrim, 'inputs:st');
    let uvSet: 0 | 1 = 0;
    let scale: [number, number] = [1, 1];
    let offset: [number, number] = [0, 0];
    let rotationRad = 0;
    if (uvIn.source === 'connection') {
      const uvId = shaderId(uvIn.sourcePrim);
      if (uvId === 'UsdTransform2d') {
        const sV = asTuple(getAttr(stage, uvIn.sourcePrim, 'inputs:scale'));
        const oV = asTuple(getAttr(stage, uvIn.sourcePrim, 'inputs:translation'));
        const rV = asNumber(getAttr(stage, uvIn.sourcePrim, 'inputs:rotation'));
        if (sV && sV.length >= 2) scale = [sV[0]!, sV[1]!];
        if (oV && oV.length >= 2) offset = [oV[0]!, oV[1]!];
        if (rV !== undefined) rotationRad = rV * Math.PI / 180;
        // Recurse into the transform's `in` to find the primvar reader.
        const innerInp = readInput(stage, uvIn.sourcePrim, 'inputs:in');
        if (innerInp.source === 'connection') {
          const innerId = shaderId(innerInp.sourcePrim);
          if (innerId === 'UsdPrimvarReader_float2') {
            const v = asString(getAttr(stage, innerInp.sourcePrim, 'inputs:varname'));
            if (v && (v === 'st1' || v === 'st2')) uvSet = 1;
          }
        }
      } else if (uvId === 'UsdPrimvarReader_float2') {
        const v = asString(getAttr(stage, uvIn.sourcePrim, 'inputs:varname'));
        if (v && (v === 'st1' || v === 'st2')) uvSet = 1;
      }
    }
    // Determine output channel from connection tap (e.g. ".outputs:rgb" / ".outputs:r")
    const tap = inp.sourceOutput.replace(/^outputs:/, '');
    return {
      uri: file?.authored,
      uvSet,
      scale,
      offset,
      rotationRad,
      wrapS,
      wrapT,
      tap,
      sourceColorSpace: (colorSpace === 'sRGB' || colorSpace === 'raw' || colorSpace === 'auto') ? colorSpace : undefined,
      fallback: fallback ? Array.from(fallback) : undefined,
    };
  }
  warnings.push(`shader graph: ignoring unsupported node ${id ?? 'unknown'} feeding input`);
  return undefined;
};

const literalNumber = (inp: ShaderInput): number | undefined => {
  if (inp.source !== 'literal') return undefined;
  const v = inp.value as { type?: string; value?: unknown } | undefined;
  if (!v) return undefined;
  return asNumber(v as never);
};

const literalVec3 = (inp: ShaderInput): [number, number, number] | undefined => {
  if (inp.source !== 'literal') return undefined;
  return asVec3(inp.value as never);
};

const literalVec4 = (inp: ShaderInput): [number, number, number, number] | undefined => {
  if (inp.source !== 'literal') return undefined;
  return asVec4(inp.value as never);
};

const setTextureBinding = (
  mat: PbrMaterial,
  slot: TextureSlot,
  trace: TextureTrace,
  textures: Array<{ id: string; uri: string }>,
): void => {
  if (!trace.uri) return;
  const id = `usd:${trace.uri}`;
  if (!textures.some((t) => t.id === id)) textures.push({ id, uri: trace.uri });
  mat.textureIds = mat.textureIds ?? {};
  (mat.textureIds as Record<string, string>)[slot] = id;
  if (trace.scale[0] !== 1 || trace.scale[1] !== 1 || trace.offset[0] !== 0 || trace.offset[1] !== 0 || trace.rotationRad !== 0 || trace.uvSet !== 0) {
    mat.textureTransforms = mat.textureTransforms ?? {};
    (mat.textureTransforms as Record<string, unknown>)[slot] = {
      scale: trace.scale,
      offset: trace.offset,
      rotationRad: trace.rotationRad,
      uvSet: trace.uvSet,
    };
  }
  if (trace.wrapS || trace.wrapT) {
    mat.textureSamplers = mat.textureSamplers ?? {};
    (mat.textureSamplers as Record<string, TextureSampler>)[slot] = {
      wrapS: wrapToken(trace.wrapS),
      wrapT: wrapToken(trace.wrapT),
      minFilter: 'linearMipmapLinear',
      magFilter: 'linear',
      anisotropy: 8,
    };
  }
};

const translateUsdPreviewSurface = (
  stage: Stage,
  shader: ComposedPrim,
  warnings: string[],
): ShadeConvertResult => {
  const textures: Array<{ id: string; uri: string }> = [];
  const mat = createDefaultMaterial({ name: shader.path });

  // Diffuse / Base color.
  const diffuse = readInput(stage, shader, 'inputs:diffuseColor');
  const baseLit = literalVec3(diffuse);
  if (baseLit) mat.baseColor = [baseLit[0], baseLit[1], baseLit[2], mat.baseColor[3]];
  const diffuseTex = traceTexture(stage, diffuse, warnings);
  if (diffuseTex) setTextureBinding(mat, 'baseColor', diffuseTex, textures);

  // Opacity.
  const opacity = readInput(stage, shader, 'inputs:opacity');
  const opLit = literalNumber(opacity);
  if (opLit !== undefined) {
    mat.baseColor = [mat.baseColor[0], mat.baseColor[1], mat.baseColor[2], opLit];
    if (opLit < 1) mat.transparent = true;
  }
  // Texture-driven opacity: in UsdPreviewSurface this is almost always the
  // alpha channel of the diffuseColor texture (used to punch out cutouts on
  // chassis/badges/etc.). The Stunner gbuffer reads `effectiveBaseColor.a`
  // when `transparent` is true, so flagging the material is sufficient — the
  // baseColor texture (RGBA) supplies the alpha we need.
  const opacityTex = traceTexture(stage, opacity, warnings);
  if (opacityTex) {
    mat.transparent = true;
    if (diffuseTex && opacityTex.uri !== diffuseTex.uri) {
      warnings.push(
        `${shader.path}: inputs:opacity texture (${opacityTex.uri}) differs from diffuse (${diffuseTex.uri}); opacity ignored (only baseColor.a is read)`,
      );
    }
  }

  const opacityThreshold = literalNumber(readInput(stage, shader, 'inputs:opacityThreshold'));
  if (opacityThreshold !== undefined && opacityThreshold > 0) {
    // Stunner doesn't model alpha cutoff explicitly; flag transparent.
    mat.transparent = true;
  }

  // Metallic / Roughness.
  const metallic = readInput(stage, shader, 'inputs:metallic');
  const ml = literalNumber(metallic);
  if (ml !== undefined) mat.metallic = ml;
  const metalTex = traceTexture(stage, metallic, warnings);
  if (metalTex) setTextureBinding(mat, 'metallic', metalTex, textures);

  const rough = readInput(stage, shader, 'inputs:roughness');
  const rl = literalNumber(rough);
  if (rl !== undefined) mat.roughness = rl;
  const roughTex = traceTexture(stage, rough, warnings);
  if (roughTex) setTextureBinding(mat, 'roughness', roughTex, textures);

  // Occlusion.
  const occ = readInput(stage, shader, 'inputs:occlusion');
  const occTex = traceTexture(stage, occ, warnings);
  if (occTex) setTextureBinding(mat, 'ao', occTex, textures);

  // Normal.
  const normalIn = readInput(stage, shader, 'inputs:normal');
  const normalTex = traceTexture(stage, normalIn, warnings);
  if (normalTex) setTextureBinding(mat, 'normal', normalTex, textures);

  // Emissive.
  const emissive = readInput(stage, shader, 'inputs:emissiveColor');
  const eLit = literalVec3(emissive);
  if (eLit) mat.emissive = [eLit[0], eLit[1], eLit[2]];
  const eTex = traceTexture(stage, emissive, warnings);
  if (eTex) setTextureBinding(mat, 'emissive', eTex, textures);

  // Clearcoat.
  const cc = literalNumber(readInput(stage, shader, 'inputs:clearcoat'));
  if (cc !== undefined) mat.clearCoatFactor = cc;
  const ccr = literalNumber(readInput(stage, shader, 'inputs:clearcoatRoughness'));
  if (ccr !== undefined) mat.clearCoatRoughness = ccr;

  const ior = literalNumber(readInput(stage, shader, 'inputs:ior'));
  if (ior !== undefined) mat.ior = ior;

  // Glass heuristic: UsdPreviewSurface has no transmission lobe in its v1
  // spec, so authors universally fake glass with `opacity < 1` on a
  // non-metallic surface. Treat that as physical dielectric glass: enable
  // two-sided rendering, drop shadow casting, and add a small clearcoat so
  // the Fresnel rim renders correctly. This matches how QuickLook /
  // RealityKit interpret the same authored data.
  const isGlassLike =
    mat.transparent === true && mat.metallic < 0.05 && mat.baseColor[3] < 0.95;
  if (isGlassLike) {
    mat.twoSided = true;
    mat.castsShadows = false;
    if (mat.clearCoatFactor === 0) mat.clearCoatFactor = 1.0;
    if (mat.clearCoatRoughness === 0) mat.clearCoatRoughness = 0.03;
    if (ior === undefined) mat.ior = 1.5;
  }

  return { material: mat, textures, warnings };
};

const translateMaterialXStandardSurface = (
  stage: Stage,
  shader: ComposedPrim,
  warnings: string[],
): ShadeConvertResult => {
  const textures: Array<{ id: string; uri: string }> = [];
  const mat = createDefaultMaterial({ name: shader.path });

  const baseColor = readInput(stage, shader, 'inputs:base_color');
  const bcLit = literalVec3(baseColor);
  if (bcLit) mat.baseColor = [bcLit[0], bcLit[1], bcLit[2], mat.baseColor[3]];
  const bcTex = traceTexture(stage, baseColor, warnings);
  if (bcTex) setTextureBinding(mat, 'baseColor', bcTex, textures);

  const metalness = literalNumber(readInput(stage, shader, 'inputs:metalness'));
  if (metalness !== undefined) mat.metallic = metalness;
  const specRough = literalNumber(readInput(stage, shader, 'inputs:specular_roughness'));
  if (specRough !== undefined) mat.roughness = specRough;

  const normalIn = readInput(stage, shader, 'inputs:normal');
  const normalTex = traceTexture(stage, normalIn, warnings);
  if (normalTex) setTextureBinding(mat, 'normal', normalTex, textures);

  const emit = literalNumber(readInput(stage, shader, 'inputs:emission'));
  const emitColor = literalVec3(readInput(stage, shader, 'inputs:emission_color'));
  if (emitColor) mat.emissive = [emitColor[0], emitColor[1], emitColor[2]];
  if (emit !== undefined) mat.emissiveIntensity = emit;

  const sheen = literalNumber(readInput(stage, shader, 'inputs:sheen'));
  if (sheen !== undefined && sheen > 0) {
    warnings.push(`material ${shader.path}: sheen approximated via clearcoat (Stunner has no sheen lobe)`);
    mat.clearCoatFactor = Math.max(mat.clearCoatFactor, sheen * 0.25);
  }

  const coat = literalNumber(readInput(stage, shader, 'inputs:coat'));
  if (coat !== undefined) mat.clearCoatFactor = coat;
  const coatRough = literalNumber(readInput(stage, shader, 'inputs:coat_roughness'));
  if (coatRough !== undefined) mat.clearCoatRoughness = coatRough;

  const transmission = literalNumber(readInput(stage, shader, 'inputs:transmission'));
  if (transmission !== undefined && transmission > 0) {
    mat.transparent = true;
    mat.refractionStrength = transmission;
    mat.baseColor = [mat.baseColor[0], mat.baseColor[1], mat.baseColor[2], 1 - transmission];
  }

  return { material: mat, textures, warnings };
};

/**
 * Convert a UsdShade `Material` prim into a `PbrMaterial`.
 */
export const convertShadeMaterial = (
  stage: Stage,
  materialPrim: ComposedPrim,
  warnings: string[] = [],
): ShadeConvertResult => {
  const shader = findShader(stage, materialPrim, 'surface');
  if (!shader) {
    warnings.push(`material ${materialPrim.path}: no surface shader connection — using default`);
    return { material: createDefaultMaterial({ name: materialPrim.path }), textures: [], warnings };
  }
  const id = shaderId(shader);
  const idLower = (id ?? '').toLowerCase();
  if (id === 'UsdPreviewSurface') return translateUsdPreviewSurface(stage, shader, warnings);
  if (id?.includes('standard_surface') || id?.includes('open_pbr_surface') || idLower.includes('standardsurface')) {
    return translateMaterialXStandardSurface(stage, shader, warnings);
  }
  warnings.push(`material ${materialPrim.path}: unsupported shader id '${id ?? '<none>'}' — using default`);
  // Best-effort: try standard_surface translator (it tolerates missing inputs).
  const fallback = translateMaterialXStandardSurface(stage, shader, warnings);
  // Collapse legacy unused vec4 helper warning.
  void asVec4;
  void literalVec4;
  return fallback;
};
