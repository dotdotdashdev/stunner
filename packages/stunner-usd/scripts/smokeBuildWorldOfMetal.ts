// Phase D smoke: load `world_of_metal.usdz` end-to-end and report scene stats.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { loadUsdSceneFromUrl } from '../src';

const file = resolve(
  process.cwd(),
  '../../../stunner-demo/public/models/world-of-metal/world_of_metal.usdz',
);
const fileUri = pathToFileURL(file).href;

const fetcher = async (uri: string): Promise<Uint8Array> => {
  if (uri.startsWith('file://')) return new Uint8Array(readFileSync(fileURLToPath(uri)));
  if (uri.startsWith('/') || /^[A-Za-z]:[\\/]/.test(uri)) return new Uint8Array(readFileSync(uri));
  throw new Error(`smokeBuildWorldOfMetal: unsupported URI '${uri}'`);
};

console.log(`loading scene from ${fileUri}`);
const t0 = Date.now();
const result = await loadUsdSceneFromUrl(fileUri, { fetcher });
const elapsedMs = Date.now() - t0;

console.log(`loaded in ${elapsedMs}ms`);
console.log(`scene.meshes: ${result.scene.meshes.length}`);
console.log(`scene.instancedMeshes: ${result.scene.instancedMeshes?.length ?? 0}`);
console.log(`scene.lights: ${result.scene.lights.length}`);
console.log(`scene.textureLibrary entries: ${Object.keys(result.scene.textureLibrary ?? {}).length}`);
console.log(`scene.environment: ${result.scene.environment ? 'yes' : 'no'}`);
console.log(`cameras: ${result.cameras.length}${result.cameras.length > 0 ? ` (${result.cameras.map((c) => c.name).join(', ')})` : ''}`);
console.log(`skeletons: ${result.skeletons.length}`);

// Mesh stats.
let totalVerts = 0;
let totalTris = 0;
const matCount = new Map<string, number>();
const texCount = new Map<string, number>();
for (const m of result.scene.meshes) {
  totalVerts += m.geometry.vertexCount;
  totalTris += m.geometry.indexCount / 3;
  matCount.set(m.material.name, (matCount.get(m.material.name) ?? 0) + 1);
  if (m.material.textureIds) {
    for (const id of Object.values(m.material.textureIds)) {
      if (id) texCount.set(id, (texCount.get(id) ?? 0) + 1);
    }
  }
}
console.log(`total vertices: ${totalVerts}`);
console.log(`total triangles: ${totalTris}`);
console.log(`distinct material instances: ${matCount.size}`);
console.log(`textures referenced by materials: ${texCount.size}`);

console.log(`warnings: ${result.warnings.length}`);
const summary = new Map<string, number>();
for (const w of result.warnings) {
  const key = w.split(':').slice(0, 2).join(':');
  summary.set(key, (summary.get(key) ?? 0) + 1);
}
const sortedW = [...summary.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
for (const [k, n] of sortedW) console.log(`  ${k}: ${n}`);
