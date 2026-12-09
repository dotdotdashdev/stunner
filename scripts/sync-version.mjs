#!/usr/bin/env node
// Synchronizes the Stunner monorepo version across every location that must
// stay in lockstep for a release:
//
//   - root package.json "version"
//   - packages/*/package.json "version"
//   - the STUNNER_VERSION constant exported by stunner-core's src/index.ts
//   - the STUNNER_GSPLAT_VERSION constant exported by stunner-gsplat's src/index.ts
//   - the STUNNER_USD_VERSION constant exported by stunner-usd's src/index.ts
//   - peerDependencies / devDependencies / dependencies entries in any
//     workspace package.json that reference another internal
//     @dotdotdash/* package (range prefix such as "^" is preserved)
//   - the mirrored package versions and internal dependency ranges in package-lock.json
//
// Usage:
//   node scripts/sync-version.mjs <patch|minor|major>
//   node scripts/sync-version.mjs <x.y.z>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function bump(currentVersion, kind) {
  const match = SEMVER_RE.exec(currentVersion);

  if (!match) {
    throw new Error(`Current version "${currentVersion}" is not a stable x.y.z SemVer.`);
  }

  let [major, minor, patch] = match.slice(1).map(Number);

  if (kind === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (kind === 'minor') {
    minor += 1;
    patch = 0;
  } else if (kind === 'patch') {
    patch += 1;
  } else {
    throw new Error(`Unknown bump kind "${kind}".`);
  }

  return `${major}.${minor}.${patch}`;
}

function resolveTargetVersion(currentVersion, arg) {
  if (!arg) {
    throw new Error('Usage: sync-version.mjs <patch|minor|major|x.y.z>');
  }

  if (SEMVER_RE.test(arg)) {
    return arg;
  }

  if (arg === 'patch' || arg === 'minor' || arg === 'major') {
    return bump(currentVersion, arg);
  }

  throw new Error(
    `Argument must be "patch", "minor", "major", or a stable x.y.z version; got "${arg}".`,
  );
}

function findWorkspacePackageManifestPaths() {
  const packagesDir = path.join(ROOT, 'packages');

  return fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(packagesDir, entry.name, 'package.json'))
    .filter((manifestPath) => fs.existsSync(manifestPath));
}

function replaceInternalDependencyVersions(manifest, internalNames, newVersion) {
  for (const section of ['peerDependencies', 'devDependencies', 'dependencies']) {
    const deps = manifest[section];
    if (!deps) continue;

    for (const name of Object.keys(deps)) {
      if (!internalNames.has(name)) continue;

      const currentSpec = deps[name];
      const prefix = /^\D*/.exec(currentSpec)[0];
      deps[name] = `${prefix}${newVersion}`;
    }
  }
}

function replaceVersionConstant(filePath, constantName, newVersion) {
  const source = fs.readFileSync(filePath, 'utf8');
  const pattern = new RegExp(`(export const ${constantName} = )'[^']*'(;)`);

  if (!pattern.test(source)) {
    throw new Error(`Could not find "${constantName}" export in ${filePath}.`);
  }

  fs.writeFileSync(filePath, source.replace(pattern, `$1'${newVersion}'$2`), 'utf8');
}

function updateLockfileVersion(lockfilePath, packageManifestPaths, internalNames, newVersion) {
  if (!fs.existsSync(lockfilePath)) return;

  const lockfile = readJson(lockfilePath);
  lockfile.version = newVersion;

  if (lockfile.packages && lockfile.packages['']) {
    lockfile.packages[''].version = newVersion;
  }

  for (const manifestPath of packageManifestPaths) {
    const workspaceKey = path.relative(ROOT, path.dirname(manifestPath)).split(path.sep).join('/');
    const workspace = lockfile.packages?.[workspaceKey];
    if (!workspace) continue;
    workspace.version = newVersion;
    replaceInternalDependencyVersions(workspace, internalNames, newVersion);
  }

  writeJson(lockfilePath, lockfile);
}

function main() {
  const rootManifestPath = path.join(ROOT, 'package.json');
  const rootManifest = readJson(rootManifestPath);
  const currentVersion = rootManifest.version;

  const targetVersion = resolveTargetVersion(currentVersion, process.argv[2]);

  if (targetVersion === currentVersion) {
    console.log(`Version is already ${targetVersion}; nothing to do.`);
    return;
  }

  const packageManifestPaths = findWorkspacePackageManifestPaths();
  const packageManifests = packageManifestPaths.map(readJson);

  const internalNames = new Set([
    rootManifest.name,
    ...packageManifests.map((manifest) => manifest.name),
  ]);

  rootManifest.version = targetVersion;
  writeJson(rootManifestPath, rootManifest);

  packageManifestPaths.forEach((manifestPath, index) => {
    const manifest = packageManifests[index];
    manifest.version = targetVersion;
    replaceInternalDependencyVersions(manifest, internalNames, targetVersion);
    writeJson(manifestPath, manifest);
  });

  const coreIndexPath = path.join(ROOT, 'packages', 'stunner-core', 'src', 'index.ts');
  const gsplatIndexPath = path.join(ROOT, 'packages', 'stunner-gsplat', 'src', 'index.ts');
  const usdIndexPath = path.join(ROOT, 'packages', 'stunner-usd', 'src', 'index.ts');

  replaceVersionConstant(coreIndexPath, 'STUNNER_VERSION', targetVersion);
  replaceVersionConstant(gsplatIndexPath, 'STUNNER_GSPLAT_VERSION', targetVersion);
  replaceVersionConstant(usdIndexPath, 'STUNNER_USD_VERSION', targetVersion);

  updateLockfileVersion(
    path.join(ROOT, 'package-lock.json'),
    packageManifestPaths,
    internalNames,
    targetVersion,
  );

  console.log(`Synchronized version: ${currentVersion} -> ${targetVersion}`);
  console.log('Updated:');
  console.log(`  - ${path.relative(ROOT, rootManifestPath)}`);
  packageManifestPaths.forEach((manifestPath) => {
    console.log(`  - ${path.relative(ROOT, manifestPath)}`);
  });
  console.log('  - packages/stunner-core/src/index.ts (STUNNER_VERSION)');
  console.log('  - packages/stunner-gsplat/src/index.ts (STUNNER_GSPLAT_VERSION)');
  console.log('  - packages/stunner-usd/src/index.ts (STUNNER_USD_VERSION)');
  console.log('  - package-lock.json');
}

main();
