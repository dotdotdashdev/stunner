// USD layer / spec model — see USD Core Spec §7.
//
// We mirror the spec's spec hierarchy:
//   LayerSpec → PrimSpec → (PropertySpec | VariantSetSpec)
//   VariantSetSpec → VariantSpec → (PrimSpec opinions)
// PropertySpec is either an AttributeSpec (typed value) or RelationshipSpec
// (target paths). Composition arcs are stored as list ops on PrimSpec.
//
// The USDA parser (Phase A3) and USDC parser (Phase A4) both produce values of
// these types — downstream code never knows the source format.

import type { UsdListOp, UsdTypeName, UsdValue } from './Value';

// -- Composition arc payloads -------------------------------------------------

export type UsdLayerOffset = {
  /** Time offset (frames) added to all timeSamples from the referenced layer. */
  readonly offset: number;
  /** Time scale applied to all timeSamples from the referenced layer. */
  readonly scale: number;
};

export const IDENTITY_LAYER_OFFSET: UsdLayerOffset = { offset: 0, scale: 1 };

export type UsdReference = {
  /** Authored asset path. Empty string = same-layer reference. */
  readonly assetPath: string;
  /** Target prim path inside the referenced layer (empty = defaultPrim). */
  readonly primPath: string;
  readonly layerOffset?: UsdLayerOffset;
  readonly customData?: Record<string, UsdValue>;
};

export type UsdPayload = UsdReference;

// -- Property specs -----------------------------------------------------------

export type AttributeSpec = {
  readonly kind: 'attribute';
  readonly name: string;
  readonly typeName: UsdTypeName;
  readonly variability: 'varying' | 'uniform';
  readonly custom: boolean;
  /** Static default value, if authored. */
  readonly defaultValue?: UsdValue;
  /** time → value samples, sorted by ascending time. */
  readonly timeSamples?: ReadonlyArray<{ readonly time: number; readonly value: UsdValue }>;
  /** Attribute connections (`attr.connect = </Other.attr>`). */
  readonly connections?: UsdListOp<string>;
  /** Free-form metadata (e.g. interpolation, elementSize, colorSpace). */
  readonly metadata?: Record<string, UsdValue>;
};

export type RelationshipSpec = {
  readonly kind: 'relationship';
  readonly name: string;
  readonly custom: boolean;
  readonly targets?: UsdListOp<string>;
  readonly metadata?: Record<string, UsdValue>;
};

export type PropertySpec = AttributeSpec | RelationshipSpec;

// -- Variant specs ------------------------------------------------------------

export type VariantSpec = {
  readonly name: string;
  readonly prim: PrimSpec;
};

export type VariantSetSpec = {
  readonly name: string;
  readonly variants: ReadonlyArray<VariantSpec>;
};

// -- Prim specs ---------------------------------------------------------------

export type PrimSpecifier = 'def' | 'over' | 'class';

export type PrimSpec = {
  readonly specifier: PrimSpecifier;
  /** Local name (last path segment); empty string for the layer pseudo-root. */
  readonly name: string;
  /** Schema type token (e.g. 'Mesh', 'Xform', 'SphereLight'). May be empty. */
  readonly typeName: string;
  readonly active?: boolean;
  readonly instanceable?: boolean;
  readonly kind?: string;
  readonly purpose?: string;
  readonly children: ReadonlyArray<PrimSpec>;
  readonly properties: ReadonlyArray<PropertySpec>;
  readonly variantSets: ReadonlyArray<VariantSetSpec>;
  readonly variantSelection?: Readonly<Record<string, string>>;
  // Composition arc list ops:
  readonly references?: UsdListOp<UsdReference>;
  readonly payloads?: UsdListOp<UsdPayload>;
  readonly inherits?: UsdListOp<string>;
  readonly specializes?: UsdListOp<string>;
  readonly primOrder?: UsdListOp<string>;
  readonly propertyOrder?: UsdListOp<string>;
  readonly metadata?: Record<string, UsdValue>;
};

// -- Layer spec ---------------------------------------------------------------

export type LayerSpec = {
  /** Identifier for the layer (URI-ish). Used for relative resolution. */
  readonly identifier: string;
  /** Source format the layer was parsed from. */
  readonly format: 'usda' | 'usdc';
  /** Sub-layer asset paths, ordered strongest first per spec §10. */
  readonly subLayers?: ReadonlyArray<{
    readonly assetPath: string;
    readonly layerOffset?: UsdLayerOffset;
  }>;
  /** Optional default prim name (`defaultPrim` metadata). */
  readonly defaultPrim?: string;
  /** Stage-level frame metadata. */
  readonly startTimeCode?: number;
  readonly endTimeCode?: number;
  readonly timeCodesPerSecond?: number;
  readonly framesPerSecond?: number;
  /** Up-axis hint ('Y' or 'Z'). */
  readonly upAxis?: 'Y' | 'Z';
  /** Linear scene scale (metersPerUnit). */
  readonly metersPerUnit?: number;
  /** customLayerData dictionary. */
  readonly customLayerData?: Record<string, UsdValue>;
  /** Top-level prim specs. */
  readonly rootPrims: ReadonlyArray<PrimSpec>;
};
