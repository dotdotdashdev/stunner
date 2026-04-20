// Phase C smoke: compose `world_of_metal.usdz` into a Stage and report stats.
//
// Run from stunner/packages/stunner-usd:
//   npx tsx scripts/smokeStageWorldOfMetal.ts

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { openStage } from '../src/Stage';

const file = resolve(
  process.cwd(),
  '../../../stunner-demo/public/models/world-of-metal/world_of_metal.usdz',
);
const fileUri = pathToFileURL(file).href;

const fetcher = async (uri: string): Promise<Uint8Array> => {
  if (uri.startsWith('file://')) {
    return new Uint8Array(readFileSync(fileURLToPath(uri)));
  }
  if (uri.startsWith('/') || /^[A-Za-z]:[\\/]/.test(uri)) {
    return new Uint8Array(readFileSync(uri));
  }
  throw new Error(`smokeStageWorldOfMetal: unsupported URI '${uri}'`);
};

console.log(`opening stage ${fileUri}`);
const stage = await openStage(fileUri, { fetcher });

let prims = 0;
let attrs = 0;
let rels = 0;
const types = new Map<string, number>();
for (const prim of stage.traverse()) {
  prims += 1;
  const tn = prim.typeName || '<untyped>';
  types.set(tn, (types.get(tn) ?? 0) + 1);
  for (const prop of prim.properties.values()) {
    if (prop.kind === 'attribute') attrs += 1;
    else rels += 1;
  }
}

console.log(`composed prims: ${prims}`);
console.log(`composed attributes: ${attrs}`);
console.log(`composed relationships: ${rels}`);
console.log(`default prim: ${stage.defaultPrimName ?? '<none>'}`);
const dp = stage.getDefaultPrim();
if (dp) console.log(`default prim path: ${dp.path}, type=${dp.typeName || '<untyped>'}, kids=${dp.children.length}`);
console.log('top type counts:');
const sorted = [...types.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
for (const [tn, n] of sorted) console.log(`  ${tn}: ${n}`);

const tr = stage.getTimeRange();
console.log(`time range: start=${tr.start ?? '<none>'} end=${tr.end ?? '<none>'} tcps=${tr.tcps ?? '<none>'} fps=${tr.fps ?? '<none>'}`);
