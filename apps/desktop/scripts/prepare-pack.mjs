import { cpSync, existsSync, mkdirSync, rmSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = path.resolve(root, '../..');
const target = process.argv[2] || 'all'; // 'linux' | 'win' | 'mac' | 'all'

const desktopNm = path.join(root, 'node_modules');
const bgRemoveSrc = path.join(repoRoot, 'packages', 'bg-remove');
const bgRemoveDst = path.join(desktopNm, '@nesty', 'bg-remove');

function ensureRealCopy(src, dst) {
  mkdirSync(path.dirname(dst), { recursive: true });
  if (existsSync(dst)) rmSync(dst, { recursive: true, force: true });
  cpSync(src, dst, { recursive: true, dereference: true });
  console.log(`[prepare-pack] copied ${src} -> ${dst}`);
}

ensureRealCopy(bgRemoveSrc, bgRemoveDst);

const hoisted = path.join(repoRoot, 'node_modules');
// sharp (+ @img native binaries) phục vụ @nesty/pipelines — Phase 2 workers (doc 11 §11).
for (const pkg of ['onnxruntime-node', 'onnxruntime-common', 'pngjs', 'sharp', '@img', 'detect-libc', 'semver']) {
  const src = path.join(hoisted, pkg);
  const dst = path.join(desktopNm, pkg);
  if (!existsSync(src)) {
    console.warn(`[prepare-pack] WARN: ${src} not found, skipping`);
    continue;
  }
  if (existsSync(dst)) rmSync(dst, { recursive: true, force: true });
  cpSync(src, dst, { recursive: true, dereference: true });
  console.log(`[prepare-pack] copied ${src} -> ${dst}`);
}

// Prune onnxruntime-node binaries to only the target platform(s) to keep artifacts sane.
const ortBin = path.join(desktopNm, 'onnxruntime-node', 'bin', 'napi-v6');
const keep = {
  linux: new Set(['linux/x64']),
  win: new Set(['win32/x64']),
  mac: new Set(['darwin/arm64']),
  all: new Set(['linux/x64', 'win32/x64', 'darwin/arm64']),
}[target] || new Set(['linux/x64', 'win32/x64', 'darwin/arm64']);

if (existsSync(ortBin)) {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const pdir = path.join(ortBin, platform);
    if (!existsSync(pdir)) continue;
    for (const arch of ['arm64', 'x64']) {
      const key = `${platform}/${arch}`;
      const adir = path.join(pdir, arch);
      if (!existsSync(adir)) continue;
      if (!keep.has(key)) {
        rmSync(adir, { recursive: true, force: true });
        console.log(`[prepare-pack] pruned onnxruntime ${key}`);
      } else {
        console.log(`[prepare-pack] kept onnxruntime ${key}`);
      }
    }
  }
}

for (const pkg of ['nest-client', 'protocol', 'pipelines']) {
  const src = path.join(repoRoot, 'packages', pkg);
  const dst = path.join(desktopNm, '@nesty', pkg);
  if (existsSync(src)) ensureRealCopy(src, dst);
}

console.log(`[prepare-pack] done (target=${target})`);
