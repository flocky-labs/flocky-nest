#!/usr/bin/env node
/**
 * Đo exec THẬT của upscale trên host hiện tại — nguồn dữ liệu calibration
 * cho `upscaleExecEstimateMs` (packages/pipelines/src/upscale.ts).
 *
 * Chạy worker production (dist/upscale-worker.js) + model thật pin manifest.
 * Kết quả in ra `RESULT ...` từng size — copy vào bảng hằng số trong
 * upscale.ts (kèm ngày + host) rồi chạy lại test accuracy trong
 * test/upscale-estimate.test.ts để ghim sai số < 50%.
 *
 * Yêu cầu: `npm run build -w @nesty/pipelines` trước; models có sẵn theo
 * NESTY_MODELS_DIR hoặc /home/admin/source/infrastructure/nest/.local/models.
 * Mất ~15 phút cho cả 4 điểm (960×720 2× một mình ~6 phút trên CPU 4-core).
 *
 * Cách chạy:
 *   node scripts/measure-upscale-exec.mjs [MODELS_DIR]
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const MODELS_DIR =
  process.argv[2] ??
  process.env.NESTY_MODELS_DIR ??
  '/home/admin/source/infrastructure/nest/.local/models';
const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist/upscale-worker.js');

function makeNoisePng(filePath, w, h) {
  // Noise có cấu trúc (giống ảnh thật, nén kém — worst case bytes/px).
  const buf = Buffer.alloc(w * h * 3);
  let s = 12345;
  for (let i = 0; i < buf.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    buf[i] = (s >>> 16) & 0xff;
  }
  return sharp(buf, { raw: { width: w, height: h, channels: 3 } })
    .png({ compressionLevel: 6 })
    .toFile(filePath);
}

function runWorker(job) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { workerData: job });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`worker exited ${code}`));
    });
  });
}

const manifest = JSON.parse(readFileSync(path.join(MODELS_DIR, 'manifest.json'), 'utf8'));
const upscaleEntry = manifest.models.find((m) => m.pipeline === 'upscale');
if (!upscaleEntry) {
  console.error(`no upscale model in ${path.join(MODELS_DIR, 'manifest.json')}`);
  process.exit(1);
}

const dir = mkdtempSync(path.join(os.tmpdir(), 'nesty-measure-'));
const sizes = [
  [480, 360, 2],
  [640, 480, 2],
  [480, 360, 4],
  [960, 720, 2],
];

for (const [w, h, scale] of sizes) {
  const inputPath = path.join(dir, `in-${w}x${h}.png`);
  const outputPath = path.join(dir, `out-${w}x${h}-${scale}x.png`);
  await makeNoisePng(inputPath, w, h);
  const bytes = readFileSync(inputPath).byteLength;
  const started = Date.now();
  const result = await runWorker({
    modelPath: path.join(MODELS_DIR, upscaleEntry.file),
    inputPath,
    outputPath,
    scale,
  });
  const execMs = Date.now() - started;
  const mp = (w * h) / 1e6;
  console.log(
    `RESULT ${w}x${h} scale=${scale} input_bytes=${bytes} (${(bytes / (w * h)).toFixed(2)} B/px) ` +
      `exec_ms=${execMs} (${(execMs / 1000).toFixed(1)}s) inference_ms=${result.metrics.inference_ms} ` +
      `s_per_input_mp=${(execMs / 1000 / mp).toFixed(0)} ok=${result.ok}`,
  );
}
rmSync(dir, { recursive: true, force: true });
console.log('MEASURE_DONE');
