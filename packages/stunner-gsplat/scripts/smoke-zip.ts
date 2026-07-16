import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readZipEntries } from '../src/container/ZipReader.ts';

const archivePath = resolve(process.cwd(), '../stunner-demo/public/models/sog/shell-1.sog');
const bytes = readFileSync(archivePath);
const entries = await readZipEntries(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const expected = [
  'license.txt',
  'meta.json',
  'means_l.webp',
  'means_u.webp',
  'quats.webp',
  'scales.webp',
  'sh0.webp',
  'shN_centroids.webp',
  'shN_labels.webp',
] as const;
const expectedSizes = new Map<string, number>([
  ['license.txt', 301],
  ['meta.json', 15566],
  ['means_l.webp', 813628],
  ['means_u.webp', 284924],
  ['quats.webp', 797816],
  ['scales.webp', 778488],
  ['sh0.webp', 880990],
  ['shN_centroids.webp', 2570360],
  ['shN_labels.webp', 521052],
]);

for (const name of expected) {
  if (!entries.has(name)) {
    throw new Error(`Missing entry ${name}`);
  }
  const data = entries.get(name);
  if (!data) {
    throw new Error(`Missing decoded payload for ${name}`);
  }
  const expectedSize = expectedSizes.get(name);
  if (expectedSize === undefined) {
    continue;
  }
  if (data.byteLength !== expectedSize) {
    throw new Error(`Unexpected size for ${name}: ${data.byteLength} (expected ${expectedSize})`);
  }
}

console.log(`zip smoke ok (${entries.size} entries)`);
