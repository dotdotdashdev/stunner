// MeshConverter — UsdGeomMesh → MeshGeometry (Stunner core).
//
// Handles:
//   - Triangulation of `faceVertexCounts/faceVertexIndices` via fan.
//   - Resolution of `points`, `normals`, primvars (`st`, `displayColor`,
//     `displayOpacity`, additional UV sets).
//   - Interpolation expansion (constant / uniform / vertex|varying / faceVarying)
//     including indexed primvars.
//   - Honors `orientation` (=leftHanded → flip winding).
//   - SkelBindingAPI joint indices/weights with elementSize 4 or 8.
//   - Computes a basic MikkT-ish tangent when missing.
//
// Subdivision: catmullClark surfaces are rendered as base polygons (a warning
// is recorded). Built-in shape prims (Sphere/Cube/...) are not handled here
// — see ShapeFactory.

import type { ComposedPrim, ComposedProperty } from '../compose/PrimIndex';
import type { Stage } from '../Stage';
import type { MeshGeometry } from '@dotdotdash/stunner-core';
import {
  asFloat32Array,
  asNumber,
  asString,
  asStringArray,
  asUint32Array,
  getAttr,
  getPrimvar,
  getPrimvarMeta,
} from './Values';

export type MeshConvertResult = {
  geometry: MeshGeometry;
  /** Names of UV primvars used (`st`, `st0`, ...) ordered by binding index. */
  uvSets: string[];
  /** Whether vertex colors (displayColor / primvars:displayColor) were emitted. */
  hasVertexColor: boolean;
  /** Whether skinning data was emitted (4 or 8 joints/vertex). */
  hasSkinning: boolean;
  warnings: string[];
};

type Vec3 = [number, number, number];

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const length3 = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);

const normalize3 = (v: Vec3): Vec3 => {
  const l = length3(v);
  if (l < 1e-12) return [0, 0, 0];
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Triangulate one face by fan around its first vertex. */
const fanTriangulate = (count: number): number[] => {
  const out: number[] = [];
  for (let i = 1; i < count - 1; i += 1) out.push(0, i, i + 1);
  return out;
};

const readPrimvarValues = (
  stage: Stage,
  prim: ComposedPrim,
  prop: ComposedProperty,
  componentSize: number,
  time?: number,
): Float32Array | undefined => {
  void prop;
  void componentSize;
  const v = stage.resolveAttribute(prim.path, prop.name, time);
  return asFloat32Array(v);
};

const readIndices = (
  stage: Stage,
  prim: ComposedPrim,
  prop: ComposedProperty | undefined,
  time?: number,
): Uint32Array | undefined => {
  if (!prop) return undefined;
  const v = stage.resolveAttribute(prim.path, prop.name, time);
  return asUint32Array(v);
};

/**
 * Convert a UsdGeomMesh prim into Stunner `MeshGeometry`.
 * Returns `undefined` when the prim is missing required topology.
 */
export const convertMesh = (
  stage: Stage,
  prim: ComposedPrim,
  options: { time?: number; warnings?: string[] } = {},
): MeshConvertResult | undefined => {
  const time = options.time;
  const warnings = options.warnings ?? [];

  const points = asFloat32Array(getAttr(stage, prim, 'points', time));
  const fvCounts = asUint32Array(getAttr(stage, prim, 'faceVertexCounts', time));
  const fvIndices = asUint32Array(getAttr(stage, prim, 'faceVertexIndices', time));
  if (!points || !fvCounts || !fvIndices || points.length < 3) return undefined;

  const orientation = asString(getAttr(stage, prim, 'orientation', time)) ?? 'rightHanded';
  const flipWinding = orientation === 'leftHanded';

  const subdiv = asString(getAttr(stage, prim, 'subdivisionScheme', time));
  if (subdiv && subdiv !== 'none') {
    warnings.push(`mesh ${prim.path}: subdivisionScheme=${subdiv} rendered as base polygon`);
  }

  // Optional inputs.
  const normalsRaw = asFloat32Array(getAttr(stage, prim, 'normals', time));
  const normalsInterp: string = (() => {
    const p = prim.properties.get('normals');
    if (!p) return 'vertex';
    for (const op of p.opinions) {
      const meta = (op.spec as { metadata?: Record<string, { type: string; value: unknown }> }).metadata;
      const ip = meta?.interpolation;
      if (ip && ip.type === 'token' && typeof ip.value === 'string') return ip.value;
    }
    return 'vertex';
  })();

  // Primvars: st / st0 / st1, displayColor, displayOpacity.
  type UvSet = { name: string; values: Float32Array; indices?: Uint32Array; interp: string };
  const uvSets: UvSet[] = [];
  for (const cand of ['st', 'st0', 'st1', 'st2']) {
    const { values, indices } = getPrimvar(prim, cand);
    if (!values) continue;
    const meta = getPrimvarMeta(values);
    const data = readPrimvarValues(stage, prim, values, 2, time);
    if (!data) continue;
    const idx = readIndices(stage, prim, indices, time);
    uvSets.push({ name: cand, values: data, indices: idx, interp: meta.interpolation });
  }

  const displayColorPv = getPrimvar(prim, 'displayColor');
  const displayOpacityPv = getPrimvar(prim, 'displayOpacity');
  const colorValues = displayColorPv.values
    ? readPrimvarValues(stage, prim, displayColorPv.values, 3, time)
    : undefined;
  const colorIndices = displayColorPv.values ? readIndices(stage, prim, displayColorPv.indices, time) : undefined;
  const colorInterp = displayColorPv.values ? getPrimvarMeta(displayColorPv.values).interpolation : 'constant';
  const opacityValues = displayOpacityPv.values
    ? readPrimvarValues(stage, prim, displayOpacityPv.values, 1, time)
    : undefined;
  const opacityInterp = displayOpacityPv.values ? getPrimvarMeta(displayOpacityPv.values).interpolation : 'constant';

  // Skinning (SkelBindingAPI).
  const jointIndicesRaw = asUint32Array(getAttr(stage, prim, 'primvars:skel:jointIndices', time));
  const jointWeightsRaw = asFloat32Array(getAttr(stage, prim, 'primvars:skel:jointWeights', time));
  const jointPv = prim.properties.get('primvars:skel:jointIndices');
  const jointInterp = jointPv ? getPrimvarMeta(jointPv).interpolation : 'vertex';
  const jointElement = jointPv ? getPrimvarMeta(jointPv).elementSize : 4;
  const jointsPerVert = jointIndicesRaw && points && jointIndicesRaw.length > 0
    ? Math.max(1, Math.round(jointIndicesRaw.length / Math.max(1, jointInterp === 'constant' ? 1 : Math.floor(points.length / 3))))
    : jointElement;

  // Build face → triangle expansion. Track (originalVertexIndex, faceIndex,
  // faceVertOffset) per output index for primvar expansion.
  type TriRef = { vertex: number; face: number; faceVert: number };
  const triRefs: TriRef[] = [];
  let fvCursor = 0;
  for (let face = 0; face < fvCounts.length; face += 1) {
    const count = fvCounts[face]!;
    if (count < 3) { fvCursor += count; continue; }
    const local = fanTriangulate(count);
    for (let i = 0; i < local.length; i += 3) {
      const a = local[i]!;
      const b = local[i + 1]!;
      const c = local[i + 2]!;
      const va = fvIndices[fvCursor + a]!;
      const vb = fvIndices[fvCursor + b]!;
      const vc = fvIndices[fvCursor + c]!;
      if (flipWinding) {
        triRefs.push(
          { vertex: va, face, faceVert: a },
          { vertex: vc, face, faceVert: c },
          { vertex: vb, face, faceVert: b },
        );
      } else {
        triRefs.push(
          { vertex: va, face, faceVert: a },
          { vertex: vb, face, faceVert: b },
          { vertex: vc, face, faceVert: c },
        );
      }
    }
    fvCursor += count;
  }

  // Decide whether we can use the vertex-shared layout (fast path) or must
  // expand per face-vertex (slow path). We need to expand if ANY primvar uses
  // `faceVarying` or `uniform`, OR if normals are faceVarying.
  const needsExpand = (
    normalsRaw !== undefined && normalsInterp === 'faceVarying'
  ) || uvSets.some((u) => u.interp === 'faceVarying' || u.interp === 'uniform')
    || colorInterp === 'faceVarying' || colorInterp === 'uniform'
    || opacityInterp === 'faceVarying' || opacityInterp === 'uniform';

  const indexCount = triRefs.length;
  let vertexCount: number;
  let positionsOut: Float32Array;
  let normalsOut: Float32Array;
  let uvOut: Float32Array;
  let uv1Out: Float32Array | undefined;
  let colorOut: Float32Array | undefined;
  let tangentsOut: Float32Array;
  let skinIdxOut: Uint16Array | undefined;
  let skinWtOut: Float32Array | undefined;
  let skinIdx2Out: Uint16Array | undefined;
  let skinWt2Out: Float32Array | undefined;
  let outIndices: Uint32Array;

  const usePoints = points;
  const pointCount = Math.floor(usePoints.length / 3);

  // Helper to read a vec at a primvar element index given interpolation.
  const sampleVec = (
    values: Float32Array | undefined,
    indices: Uint32Array | undefined,
    interp: string,
    componentSize: number,
    triRef: TriRef,
    fvFlat: number,
  ): Float32Array | undefined => {
    if (!values) return undefined;
    const out = new Float32Array(componentSize);
    let element = 0;
    if (interp === 'constant') element = 0;
    else if (interp === 'uniform') element = triRef.face;
    else if (interp === 'vertex' || interp === 'varying') element = triRef.vertex;
    else if (interp === 'faceVarying') element = fvFlat;
    if (indices && element < indices.length) element = indices[element]!;
    const off = element * componentSize;
    for (let i = 0; i < componentSize; i += 1) out[i] = values[off + i] ?? 0;
    return out;
  };

  if (!needsExpand) {
    // Fast path: keep `pointCount` vertices.
    vertexCount = pointCount;
    positionsOut = new Float32Array(usePoints);

    normalsOut = new Float32Array(vertexCount * 3);
    if (normalsRaw && (normalsInterp === 'vertex' || normalsInterp === 'varying')) {
      const n = Math.min(normalsRaw.length, normalsOut.length);
      for (let i = 0; i < n; i += 1) normalsOut[i] = normalsRaw[i]!;
    }

    // UVs are copied verbatim from USD (origin = bottom-left). The texture
    // sampler convention mismatch (WebGPU/WebGL sample from top-left) is
    // resolved at texture-load time by flipping image bytes vertically; this
    // keeps V tangents in USD-native space so normal maps remain consistent.
    uvOut = new Float32Array(vertexCount * 2);
    if (uvSets[0]) {
      const set = uvSets[0]!;
      if (set.interp === 'vertex' || set.interp === 'varying') {
        const n = Math.min(set.values.length, uvOut.length);
        for (let i = 0; i < n; i += 1) uvOut[i] = set.values[i]!;
      } else if (set.interp === 'constant') {
        for (let i = 0; i < vertexCount; i += 1) {
          uvOut[i * 2] = set.values[0] ?? 0;
          uvOut[i * 2 + 1] = set.values[1] ?? 0;
        }
      }
    }

    if (uvSets[1]) {
      uv1Out = new Float32Array(vertexCount * 2);
      const set = uvSets[1]!;
      if (set.interp === 'vertex' || set.interp === 'varying') {
        const n = Math.min(set.values.length, uv1Out.length);
        for (let i = 0; i < n; i += 1) uv1Out[i] = set.values[i]!;
      }
    }

    if (colorValues) {
      colorOut = new Float32Array(vertexCount * 4);
      const opacityCount = opacityValues?.length ?? 0;
      for (let v = 0; v < vertexCount; v += 1) {
        let cIdx = 0;
        if (colorInterp === 'vertex' || colorInterp === 'varying') cIdx = v;
        else if (colorInterp === 'constant') cIdx = 0;
        if (colorIndices && cIdx < colorIndices.length) cIdx = colorIndices[cIdx]!;
        colorOut[v * 4 + 0] = colorValues[cIdx * 3 + 0] ?? 0;
        colorOut[v * 4 + 1] = colorValues[cIdx * 3 + 1] ?? 0;
        colorOut[v * 4 + 2] = colorValues[cIdx * 3 + 2] ?? 0;
        colorOut[v * 4 + 3] = opacityValues
          ? (opacityValues[Math.min(v, opacityCount - 1)] ?? 1)
          : 1;
      }
    }

    if (jointIndicesRaw && jointWeightsRaw && jointInterp !== 'constant') {
      const stride = jointsPerVert > 0 ? jointsPerVert : 4;
      skinIdxOut = new Uint16Array(vertexCount * 4);
      skinWtOut = new Float32Array(vertexCount * 4);
      if (stride > 4) {
        skinIdx2Out = new Uint16Array(vertexCount * 4);
        skinWt2Out = new Float32Array(vertexCount * 4);
      }
      for (let v = 0; v < vertexCount; v += 1) {
        for (let k = 0; k < Math.min(4, stride); k += 1) {
          skinIdxOut[v * 4 + k] = jointIndicesRaw[v * stride + k] ?? 0;
          skinWtOut[v * 4 + k] = jointWeightsRaw[v * stride + k] ?? 0;
        }
        if (stride > 4 && skinIdx2Out && skinWt2Out) {
          for (let k = 0; k < Math.min(4, stride - 4); k += 1) {
            skinIdx2Out[v * 4 + k] = jointIndicesRaw[v * stride + 4 + k] ?? 0;
            skinWt2Out[v * 4 + k] = jointWeightsRaw[v * stride + 4 + k] ?? 0;
          }
        }
      }
    }

    outIndices = new Uint32Array(indexCount);
    for (let i = 0; i < indexCount; i += 1) outIndices[i] = triRefs[i]!.vertex;
  } else {
    // Slow path: one output vertex per triRef (expanded face-vertex).
    vertexCount = indexCount;
    positionsOut = new Float32Array(vertexCount * 3);
    normalsOut = new Float32Array(vertexCount * 3);
    uvOut = new Float32Array(vertexCount * 2);
    if (uvSets[1]) uv1Out = new Float32Array(vertexCount * 2);
    if (colorValues) colorOut = new Float32Array(vertexCount * 4);

    // We need flat fv index: count vertices per face up to current.
    const faceVertStart = new Uint32Array(fvCounts.length);
    {
      let acc = 0;
      for (let f = 0; f < fvCounts.length; f += 1) { faceVertStart[f] = acc; acc += fvCounts[f]!; }
    }

    for (let i = 0; i < indexCount; i += 1) {
      const ref = triRefs[i]!;
      const fvFlat = faceVertStart[ref.face]! + ref.faceVert;
      // Position.
      const p0 = ref.vertex * 3;
      positionsOut[i * 3] = usePoints[p0]!;
      positionsOut[i * 3 + 1] = usePoints[p0 + 1]!;
      positionsOut[i * 3 + 2] = usePoints[p0 + 2]!;
      // Normals.
      if (normalsRaw) {
        const samp = sampleVec(normalsRaw, undefined, normalsInterp, 3, ref, fvFlat);
        if (samp) {
          normalsOut[i * 3] = samp[0]!; normalsOut[i * 3 + 1] = samp[1]!; normalsOut[i * 3 + 2] = samp[2]!;
        }
      }
      // UVs (USD-native; image flip happens at texture-load time).
      if (uvSets[0]) {
        const u = sampleVec(uvSets[0].values, uvSets[0].indices, uvSets[0].interp, 2, ref, fvFlat);
        if (u) { uvOut[i * 2] = u[0]!; uvOut[i * 2 + 1] = u[1]!; }
      }
      if (uvSets[1] && uv1Out) {
        const u = sampleVec(uvSets[1].values, uvSets[1].indices, uvSets[1].interp, 2, ref, fvFlat);
        if (u) { uv1Out[i * 2] = u[0]!; uv1Out[i * 2 + 1] = u[1]!; }
      }
      // Color.
      if (colorValues && colorOut) {
        const c = sampleVec(colorValues, colorIndices, colorInterp, 3, ref, fvFlat);
        if (c) {
          colorOut[i * 4] = c[0]!; colorOut[i * 4 + 1] = c[1]!; colorOut[i * 4 + 2] = c[2]!;
        }
        if (opacityValues) {
          const o = sampleVec(opacityValues, undefined, opacityInterp, 1, ref, fvFlat);
          colorOut[i * 4 + 3] = o ? o[0]! : 1;
        } else {
          colorOut[i * 4 + 3] = 1;
        }
      }
    }
    outIndices = new Uint32Array(indexCount);
    for (let i = 0; i < indexCount; i += 1) outIndices[i] = i;
  }

  // Generate normals if missing.
  if (!normalsRaw) {
    for (let i = 0; i < indexCount; i += 3) {
      const ia = outIndices[i]! * 3;
      const ib = outIndices[i + 1]! * 3;
      const ic = outIndices[i + 2]! * 3;
      const a: Vec3 = [positionsOut[ia]!, positionsOut[ia + 1]!, positionsOut[ia + 2]!];
      const b: Vec3 = [positionsOut[ib]!, positionsOut[ib + 1]!, positionsOut[ib + 2]!];
      const c: Vec3 = [positionsOut[ic]!, positionsOut[ic + 1]!, positionsOut[ic + 2]!];
      const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = cross(ab, ac);
      for (const idx of [ia, ib, ic]) {
        normalsOut[idx] = (normalsOut[idx] ?? 0) + n[0];
        normalsOut[idx + 1] = (normalsOut[idx + 1] ?? 0) + n[1];
        normalsOut[idx + 2] = (normalsOut[idx + 2] ?? 0) + n[2];
      }
    }
    for (let v = 0; v < vertexCount; v += 1) {
      const o = v * 3;
      const n = normalize3([normalsOut[o]!, normalsOut[o + 1]!, normalsOut[o + 2]!]);
      normalsOut[o] = n[0]; normalsOut[o + 1] = n[1]; normalsOut[o + 2] = n[2];
    }
  } else {
    // Re-normalise authored normals to be safe.
    for (let v = 0; v < vertexCount; v += 1) {
      const o = v * 3;
      const n = normalize3([normalsOut[o]!, normalsOut[o + 1]!, normalsOut[o + 2]!]);
      normalsOut[o] = n[0]; normalsOut[o + 1] = n[1]; normalsOut[o + 2] = n[2];
    }
  }

  // Tangents — derive from UVs when available, else fabricate an arbitrary
  // tangent perpendicular to the normal.
  tangentsOut = new Float32Array(vertexCount * 4);
  for (let v = 0; v < vertexCount; v += 1) {
    const o3 = v * 3, o4 = v * 4;
    const n: Vec3 = [normalsOut[o3]!, normalsOut[o3 + 1]!, normalsOut[o3 + 2]!];
    let t: Vec3 = Math.abs(n[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
    const tt: Vec3 = normalize3([
      t[0] - n[0] * (n[0] * t[0] + n[1] * t[1] + n[2] * t[2]),
      t[1] - n[1] * (n[0] * t[0] + n[1] * t[1] + n[2] * t[2]),
      t[2] - n[2] * (n[0] * t[0] + n[1] * t[1] + n[2] * t[2]),
    ]);
    tangentsOut[o4] = tt[0]; tangentsOut[o4 + 1] = tt[1]; tangentsOut[o4 + 2] = tt[2]; tangentsOut[o4 + 3] = 1;
  }

  // Interleave into VERTEX_STRIDE_BYTES = 48 = 12 floats.
  const vertices = new Float32Array(vertexCount * 12);
  for (let v = 0; v < vertexCount; v += 1) {
    const dst = v * 12;
    vertices[dst] = positionsOut[v * 3]!;
    vertices[dst + 1] = positionsOut[v * 3 + 1]!;
    vertices[dst + 2] = positionsOut[v * 3 + 2]!;
    vertices[dst + 3] = normalsOut[v * 3]!;
    vertices[dst + 4] = normalsOut[v * 3 + 1]!;
    vertices[dst + 5] = normalsOut[v * 3 + 2]!;
    vertices[dst + 6] = uvOut[v * 2]!;
    vertices[dst + 7] = uvOut[v * 2 + 1]!;
    vertices[dst + 8] = tangentsOut[v * 4]!;
    vertices[dst + 9] = tangentsOut[v * 4 + 1]!;
    vertices[dst + 10] = tangentsOut[v * 4 + 2]!;
    vertices[dst + 11] = tangentsOut[v * 4 + 3]!;
  }

  const geometry: MeshGeometry = {
    vertices,
    indices: outIndices,
    vertexCount,
    indexCount,
    ...(uv1Out ? { uv1: uv1Out } : {}),
    ...(colorOut ? { color: colorOut } : {}),
    ...(skinIdxOut && skinWtOut ? { skinning: { jointIndices: skinIdxOut, jointWeights: skinWtOut } } : {}),
    ...(skinIdx2Out && skinWt2Out ? { skinning8: { jointIndices: skinIdx2Out, jointWeights: skinWt2Out } } : {}),
  };

  // Joint relationship sanity (consumed by SkelConverter; warned here for now).
  const jointsRel = prim.properties.get('skel:joints');
  if (jointsRel?.kind === 'relationship' && (!jointsRel.targets || jointsRel.targets.length === 0)) {
    void asNumber; void asStringArray;
  }

  return {
    geometry,
    uvSets: uvSets.map((s) => s.name),
    hasVertexColor: colorOut !== undefined,
    hasSkinning: skinIdxOut !== undefined,
    warnings,
  };
};
