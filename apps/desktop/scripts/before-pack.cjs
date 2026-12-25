// electron-builder beforePack hook: ensure workspace packages and native deps
// are real copies (not symlinks) inside the desktop app node_modules.
const { cpSync, existsSync, mkdirSync, rmSync } = require('node:fs');
const path = require('node:path');

function ensureRealCopy(src, dst) {
  mkdirSync(path.dirname(dst), { recursive: true });
  if (existsSync(dst)) rmSync(dst, { recursive: true, force: true });
  cpSync(src, dst, { recursive: true, dereference: true });
  console.log(`[before-pack] copied ${src} -> ${dst}`);
}

exports.default = async function beforePack(context) {
  const appDir = context.appDir || context.packager?.info?._appDir || context.packager?.projectDir;
  if (!appDir) {
    console.log('[before-pack] no appDir in context, skipping (keys=' + Object.keys(context||{}) + ')');
    return;
  }
  const repoRoot = path.resolve(appDir, '../..');
  const desktopNm = path.join(appDir, 'node_modules');
  const hoisted = path.join(repoRoot, 'node_modules');

  for (const pkg of ['bg-remove', 'nest-client', 'protocol', 'pipelines']) {
    const src = path.join(repoRoot, 'packages', pkg);
    const dst = path.join(desktopNm, '@nesty', pkg);
    if (existsSync(src)) ensureRealCopy(src, dst);
  }
  // onnxruntime-node/pngjs/sharp(+@img): copied+pruned by prepare-pack.mjs per target.
  // Only copy if missing (do not overwrite — would undo pruning).
  for (const pkg of ['onnxruntime-node', 'onnxruntime-common', 'pngjs', 'sharp', '@img', 'detect-libc', 'semver']) {
    const src = path.join(hoisted, pkg);
    const dst = path.join(desktopNm, pkg);
    if (!existsSync(dst) && existsSync(src)) ensureRealCopy(src, dst);
  }
  console.log('[before-pack] done');
};
