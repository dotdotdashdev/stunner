// ValueResolver — resolves an attribute's value at a given time, applying
// layer offsets and held/linear interpolation per spec §6.10.

import type { UsdNumber, UsdTuple, UsdValue } from '../model';
import type { ComposedProperty } from '../compose/PrimIndex';

export type Interpolation = 'held' | 'linear';

export type ValueResolverOptions = {
  /** Default `'linear'`. */
  interpolation?: Interpolation;
};

const NUMERIC_TYPES = new Set(['double', 'float', 'half', 'int', 'uint', 'uchar', 'timecode']);
const isNumeric = (v: UsdValue): v is UsdNumber => NUMERIC_TYPES.has(v.type);

const isTuple = (v: UsdValue): v is UsdTuple => {
  const t = v.type;
  return t.startsWith('matrix') || t.startsWith('quat')
    || t === 'double2' || t === 'double3' || t === 'double4'
    || t === 'float2' || t === 'float3' || t === 'float4'
    || t === 'half2' || t === 'half3' || t === 'half4'
    || t === 'int2' || t === 'int3' || t === 'int4';
};

const lerpNumber = (a: number, b: number, t: number): number => a + (b - a) * t;

const lerpValue = (a: UsdValue, b: UsdValue, t: number): UsdValue => {
  if (a.type !== b.type) return t < 0.5 ? a : b;
  if (isNumeric(a)) {
    const bn = b as UsdNumber;
    return { type: a.type, value: lerpNumber(a.value, bn.value, t) };
  }
  if (isTuple(a)) {
    const bt = b as UsdTuple;
    if (a.value.length !== bt.value.length) return t < 0.5 ? a : b;
    const out = new Float64Array(a.value.length);
    for (let i = 0; i < out.length; i += 1) out[i] = lerpNumber(a.value[i]!, bt.value[i]!, t);
    return { type: a.type, value: out };
  }
  return t < 0.5 ? a : b;
};

export class ValueResolver {
  private readonly interpolation: Interpolation;

  constructor(options: ValueResolverOptions = {}) {
    this.interpolation = options.interpolation ?? 'linear';
  }

  /**
   * Resolve `prop` at time `t`. If `t` is undefined the default value is used
   * (or the first time sample if no default exists).
   */
  resolve(prop: ComposedProperty, t?: number): UsdValue | undefined {
    if (prop.kind !== 'attribute') return undefined;
    if (t === undefined || prop.timeSamples === undefined || prop.timeSamples.length === 0) {
      return prop.defaultValue ?? prop.timeSamples?.[0]?.value;
    }
    const samples = prop.timeSamples;
    if (t <= samples[0]!.time) return samples[0]!.value;
    if (t >= samples[samples.length - 1]!.time) return samples[samples.length - 1]!.value;
    let i = 0;
    while (i < samples.length - 1 && samples[i + 1]!.time <= t) i += 1;
    const a = samples[i]!;
    const b = samples[i + 1]!;
    if (this.interpolation === 'held' || prop.variability === 'uniform') return a.value;
    const u = (t - a.time) / (b.time - a.time);
    return lerpValue(a.value, b.value, u);
  }
}
