// Smoke test: parse a real USDZ asset and report layer statistics.
//
// Run from stunner/packages/stunner-usd:
//   npx tsx scripts/smokeWorldOfMetal.ts

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseLayerBytes } from '../src/loadLayer';
import type { PrimSpec } from '../src/model';

const file = resolve(
  process.cwd(),
  '../../../stunner-demo/public/models/world-of-metal/world_of_metal.usdz',
);

const bytes = new Uint8Array(readFileSync(file));
console.log(`reading ${file} (${bytes.byteLength} bytes)`);

import { parseUsdcCrate } from '../src/usdc';
import { readUsdzPackage } from '../src/usdz';
const pkg = readUsdzPackage(bytes);
console.log(`USDZ entries: ${pkg.entries.length}; default layer: ${pkg.defaultLayer.path}`);
const crate = parseUsdcCrate(pkg.defaultLayer.bytes);
console.log(`crate version: ${crate.version.major}.${crate.version.minor}.${crate.version.patch}`);
console.log(`tokens: ${crate.tokens.length}, strings: ${crate.strings.length}, fields: ${crate.fields.length}, fieldSets: ${crate.fieldSets.length}, paths: ${crate.paths.length}, specs: ${crate.specs.length}`);
const formCounts = new Map<number, number>();
for (const s of crate.specs) formCounts.set(s.form, (formCounts.get(s.form) ?? 0) + 1);
console.log(`spec form counts: ${Array.from(formCounts.entries()).map(([f, n]) => `form${f}=${n}`).join(', ')}`);
console.log(`first 8 paths:`);
for (let i = 0; i < Math.min(8, crate.paths.length); i += 1) {
  const p = crate.paths[i]!;
  console.log(`  [${i}] parent=${p.parent} elem='${p.element}' path='${p.path}' isProp=${p.isProperty}`);
}

const layer = parseLayerBytes(file, bytes);

let primCount = 0;
let attrCount = 0;
let relCount = 0;
const typeNames = new Map<string, number>();

const walk = (p: PrimSpec): void => {
  primCount += 1;
  const tn = p.typeName || '<untyped>';
  typeNames.set(tn, (typeNames.get(tn) ?? 0) + 1);
  for (const prop of p.properties) {
    if (prop.kind === 'attribute') attrCount += 1;
    else relCount += 1;
  }
  for (const c of p.children) walk(c);
  for (const vs of p.variantSets) {
    for (const v of vs.variants) walk(v.prim);
  }
};

for (const root of layer.rootPrims) walk(root);

console.log(`format: ${layer.format}`);
console.log(`identifier: ${layer.identifier}`);
console.log(`defaultPrim: ${layer.defaultPrim ?? '<none>'}`);
console.log(`upAxis: ${layer.upAxis ?? '<none>'}`);
console.log(`metersPerUnit: ${layer.metersPerUnit ?? '<none>'}`);
console.log(`root prims: ${layer.rootPrims.length}`);
console.log(`total prims: ${primCount}`);
console.log(`total attributes: ${attrCount}`);
console.log(`total relationships: ${relCount}`);
console.log('top type names:');
const sorted = Array.from(typeNames.entries()).sort((a, b) => b[1] - a[1]).slice(0, 12);
for (const [tn, n] of sorted) console.log(`  ${tn}: ${n}`);
