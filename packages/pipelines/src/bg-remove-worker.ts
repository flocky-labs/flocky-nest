/**
 * bg_remove inference worker (worker_threads) — ISNet salient-object
 * segmentation qua onnxruntime-node (doc 11 §11). Decode qua sharp
 * (png/jpeg/webp in — catalog formats_in), output PNG RGBA cùng kích thước
 * input, alpha = mask min-max normalize (như rembg) bilinear về WxH.
 *
 * CANCEL HỢP TÁC (finding 1, wave nest-upgrade 27/12): parent KHÔNG BAO GIỜ
 * gọi worker.terminate() khi abort — onnxruntime đang giữa native call thì
 * terminate xé N-API env → Napi::Error → CRASH CẢ PROCESS daemon. Thay vào
 * đó parent gửi `{type:'cancel'}` qua postMessage; worker tự kiểm tại các
 * checkpoint rồi tự thoát sạch. isnet chạy 1 session.run nguyên vẹn (~10s
 * trên CPU 4-core) — checkpoint sát nhất là NGAY SAU khi run trả về (bỏ qua
 * encode, zombie thoát); không có cách chặn giữa native call. File này TỰ
 * CHỨA logic cancel (không import relative module) — worker chạy dạng .ts
 * thuần không có loader để resolve relative import (vitest/ts fallback).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';

export interface BgRemoveJob {
  modelPath: string;
  inputPath: string;
  outputPath: string;
  /** Cạnh vuông đầu vào của model (isnet = 1024, u2netp = 320). */
  modelSize: number;
}

export interface BgRemoveJobOk {
  ok: true;
  bytes: number;
  metrics: Record<string, unknown>;
}

export interface BgRemoveJobErr {
  ok: false;
  error: string;
}

export type BgRemoveJobResult = BgRemoveJobOk | BgRemoveJobErr;

/* ------------------------- cancel hợp tác (27/12) ------------------------- */
class JobCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'JobCancelled';
  }
}

let cancelRequested = false;
parentPort?.on('message', (msg: unknown) => {
  if (msg && typeof msg === 'object' && (msg as { type?: unknown }).type === 'cancel') {
    cancelRequested = true;
  }
});

/** Checkpoint: đang cancel → bắn JobCancelled (outer catch xử lý). */
function checkCancelled(): void {
  if (cancelRequested) throw new JobCancelled();
}

/** Gửi kết quả cancelled rồi đóng port — thread worker thoát sạch. */
function finishCancelled(): void {
  parentPort?.postMessage({ ok: false, error: 'cancelled' } satisfies BgRemoveJobErr);
  parentPort?.removeAllListeners('message');
  parentPort?.close();
}
/* -------------------------------------------------------------------------- */

const SIZE = (workerData as BgRemoveJob).modelSize;

function squareResize(rgb: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(3 * SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    const sy = Math.min(h - 1, Math.floor((y * h) / SIZE));
    for (let x = 0; x < SIZE; x++) {
      const sx = Math.min(w - 1, Math.floor((x * w) / SIZE));
      const src = (sy * w + sx) * 3;
      const dst = (y * SIZE + x) * 3;
      out[dst] = rgb[src] ?? 0;
      out[dst + 1] = rgb[src + 1] ?? 0;
      out[dst + 2] = rgb[src + 2] ?? 0;
    }
  }
  return out;
}

function toNCHW(hwc: Float32Array): Float32Array {
  const plane = SIZE * SIZE;
  const out = new Float32Array(3 * plane);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const src = (y * SIZE + x) * 3;
      for (let c = 0; c < 3; c++) out[c * plane + y * SIZE + x] = hwc[src + c] ?? 0;
    }
  }
  return out;
}

/** Mask float32 SIZE² từ tensor đầu ra — min-max normalize như rembg. */
function maskFromTensor(tensor: Tensor): Float32Array {
  const plane = SIZE * SIZE;
  const dims = tensor.dims as number[];
  const data = tensor.data as Float32Array;
  const channels = dims.length === 4 ? (dims[1] ?? 1) : 1;
  const mask = new Float32Array(plane);
  for (let i = 0; i < plane; i++) {
    let acc = 0;
    for (let c = 0; c < channels; c++) acc += data[c * plane + i] ?? 0;
    mask[i] = acc / channels;
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < plane; i++) {
    const v = mask[i] ?? 0;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min;
  if (range > 1e-9) {
    for (let i = 0; i < plane; i++) mask[i] = ((mask[i] ?? 0) - min) / range;
  }
  return mask;
}

/** Bilinear upscale mask SIZE² → w×h. */
function upscaleMask(mask: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  const scale = SIZE;
  for (let y = 0; y < h; y++) {
    const fy = ((y + 0.5) * scale) / h - 0.5;
    const y0 = Math.max(0, Math.min(scale - 1, Math.floor(fy)));
    const y1 = Math.min(scale - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) * scale) / w - 0.5;
      const x0 = Math.max(0, Math.min(scale - 1, Math.floor(fx)));
      const x1 = Math.min(scale - 1, x0 + 1);
      const tx = fx - x0;
      const v00 = mask[y0 * scale + x0] ?? 0;
      const v01 = mask[y0 * scale + x1] ?? 0;
      const v10 = mask[y1 * scale + x0] ?? 0;
      const v11 = mask[y1 * scale + x1] ?? 0;
      out[y * w + x] =
        v00 * (1 - tx) * (1 - ty) + v01 * tx * (1 - ty) + v10 * (1 - tx) * ty + v11 * tx * ty;
    }
  }
  return out;
}

void (async () => {
  const job = workerData as BgRemoveJob;
  try {
    if (!existsSync(job.modelPath)) throw new Error(`model_not_found: ${job.modelPath}`);
    const started = Date.now();
    checkCancelled();
    const session = await InferenceSession.create(job.modelPath);
    checkCancelled();
    // flatten: bỏ alpha gốc — alpha của output do mask quyết định (cutout).
    const decoded = await sharp(job.inputPath)
      .flatten({ background: '#ffffff' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    checkCancelled();
    const { width, height } = decoded.info;
    const ch = decoded.info.channels;
    const rgb = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      rgb[i * 3] = (decoded.data[i * ch] ?? 0) / 255;
      rgb[i * 3 + 1] = (decoded.data[i * ch + 1] ?? 0) / 255;
      rgb[i * 3 + 2] = (decoded.data[i * ch + 2] ?? 0) / 255;
    }
    const inputName = session.inputNames[0];
    if (!inputName) throw new Error('model_has_no_input');
    const tensor = new Tensor('float32', toNCHW(squareResize(rgb, width, height)), [1, 3, SIZE, SIZE]);
    const results = await session.run({ [inputName]: tensor });
    checkCancelled();
    const outputName = session.outputNames[0];
    if (!outputName) throw new Error('model_has_no_output');
    const output = results[outputName];
    if (!output) throw new Error('model_has_no_output');
    const mask = upscaleMask(maskFromTensor(output), width, height);
    const rgba = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = decoded.data[i * ch] ?? 0;
      rgba[i * 4 + 1] = decoded.data[i * ch + 1] ?? 0;
      rgba[i * 4 + 2] = decoded.data[i * ch + 2] ?? 0;
      rgba[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, mask[i] ?? 0)) * 255);
    }
    const png = await sharp(rgba, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 6 })
      .toBuffer();
    writeFileSync(job.outputPath, png);
    parentPort?.postMessage({
      ok: true,
      bytes: png.byteLength,
      metrics: {
        model: job.modelPath.split(/[\\/]/).pop(),
        input_width: width,
        input_height: height,
        model_size: SIZE,
        inference_ms: Date.now() - started,
      },
    } satisfies BgRemoveJobOk);
  } catch (err) {
    if (err instanceof JobCancelled) {
      finishCancelled();
      return;
    }
    parentPort?.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies BgRemoveJobErr);
  } finally {
    // Message listener không còn việc — đóng port để thread thoát sạch.
    parentPort?.removeAllListeners('message');
    parentPort?.close();
  }
})();
