import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { resolveBuildHubUrl } from '../src/hub-config.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = path.resolve(root, '../..');
const buildHubUrl = resolveBuildHubUrl(process.env);

await build({
  bundle: true,
  platform: 'node',
  // Bake the resolved hub URL into the main bundle (see src/hub-config.ts).
  // Keep in sync with vite.config.ts.
  define: {
    __NESTY_BUILD_HUB_URL__: JSON.stringify(buildHubUrl),
  },
  // Fold the build-time URL branch so the losing staging/prod constant is
  // dropped from the bundle (and staging/prod artifacts differ on disk).
  minifySyntax: true,
  format: 'cjs',
  target: 'node22',
  // onnxruntime-node là native module — không bundle được, require runtime
  // từ node_modules (D4 #54, bg_remove). @nesty/bg-remove để external toàn phần:
  // index của nó resolve worker theo `import.meta.url`, vốn vỡ khi bundle CJS —
  // chạy từ dist ESM thật của package thì Worker path đúng tự nhiên.
  // @nesty/bg-remove: external toàn phần để worker.js resolve theo import.meta.url
  // từ dist ESM thật của package (bundle CJS vỡ URL worker). Khi electron-builder
  // đóng gói, symlink workspaces không đi theo — prepare-pack.mjs copy package thật.
  // @nesty/pipelines: cùng lý do (worker threads + onnxruntime-node + sharp là native).
  // onnxruntime-node: native .node, KHÔNG bundle được. Packaging: electron-builder
  // asarUnpack cho onnxruntime-node/onnxruntime-common/@nesty/bg-remove (fix #54)
  // để dlopen(.node) và Worker đọc file thật ngoài app.asar.
  external: [
    'electron',
    'onnxruntime-node',
    'onnxruntime-common',
    'pngjs',
    'sharp',
    '@nesty/bg-remove',
    '@nesty/pipelines',
  ],
  sourcemap: true,
  logLevel: 'info',
  entryPoints: {
    main: 'electron/main.ts',
    preload: 'electron/preload.ts',
  },
  absWorkingDir: root,
  outdir: 'dist-electron',
  outExtension: { '.js': '.cjs' },
});

// Model u2netp cho bg_remove (#54): main truyền modelPath tường minh
// `../models/u2netp.onnx` từ dist-electron/main.cjs → apps/desktop/models/.
mkdirSync(path.join(root, 'models'), { recursive: true });
copyFileSync(
  path.join(repoRoot, 'packages/bg-remove/models/u2netp.onnx'),
  path.join(root, 'models/u2netp.onnx'),
);

console.log(`[build-electron] hub URL: ${buildHubUrl}`);
