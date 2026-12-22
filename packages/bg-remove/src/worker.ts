import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { PNG } from 'pngjs';
import { InferenceSession, Tensor } from 'onnxruntime-node';

export interface BgRemoveJob {
  modelPath: string;
  inputPath: string;
  outputPath: string;
  /** Cạnh vuông đầu vào của model (u2netp = 320). */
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

const SIZE = (workerData as BgRemoveJob).modelSize;

function decodePng(path: string): { width: number; height: number; rgba: Uint8Array } {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, rgba: new Uint8Array(png.data) };
}

/** Nearest-neighbor về SIZE×SIZE (chỉ dùng cho đầu vào model — đủ cho u2netp). */
function squareResize(rgba: Uint8Array, w: number, h: number): Float32Array {
  const out = new Float32Array(3 * SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    const sy = Math.min(h - 1, Math.floor((y * h) / SIZE));
    for (let x = 0; x < SIZE; x++) {
      const sx = Math.min(w - 1, Math.floor((x * w) / SIZE));
      const src = (sy * w + sx) * 4;
      const dst = (y * SIZE + x) * 3;
      out[dst] = (rgba[src] ?? 0) / 255;
      out[dst + 1] = (rgba[src + 1] ?? 0) / 255;
      out[dst + 2] = (rgba[src + 2] ?? 0) / 255;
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
      for (let c = 0; c < 3; c++) {
        out[c * plane + y * SIZE + x] = hwc[src + c] ?? 0;
      }
    }
  }
  return out;
}

/** Mask float32 SIZE×SIZE từ tensor đầu ra (chuẩn hoá min-max như rembg). */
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

/** Bilinear upscale mask SIZE×SIZE → w×h. */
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

function composite(mask: Float32Array, src: { width: number; height: number; rgba: Uint8Array }): Buffer {
  const { width, height, rgba } = src;
  const out = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    out.data[i * 4] = rgba[i * 4] ?? 0;
    out.data[i * 4 + 1] = rgba[i * 4 + 1] ?? 0;
    out.data[i * 4 + 2] = rgba[i * 4 + 2] ?? 0;
    out.data[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, mask[i] ?? 0)) * 255);
  }
  return PNG.sync.write(out);
}

void (async () => {
  const job = workerData as BgRemoveJob;
  try {
    if (!existsSync(job.modelPath)) throw new Error(`model_not_found: ${job.modelPath}`);
    const started = Date.now();
    const session = await InferenceSession.create(job.modelPath);
    const src = decodePng(job.inputPath);
    const inputName = session.inputNames[0];
    if (!inputName) throw new Error('model_has_no_input');
    const tensor = new Tensor('float32', toNCHW(squareResize(src.rgba, src.width, src.height)), [1, 3, SIZE, SIZE]);
    const feeds: Record<string, Tensor> = { [inputName]: tensor };
    const results = await session.run(feeds);
    const outputName = session.outputNames[0];
    if (!outputName) throw new Error('model_has_no_output');
    const output = results[outputName];
    if (!output) throw new Error('model_has_no_output');
    const mask = maskFromTensor(output);
    const png = composite(upscaleMask(mask, src.width, src.height), src);
    writeFileSync(job.outputPath, png);
    parentPort?.postMessage({
      ok: true,
      bytes: png.byteLength,
      metrics: {
        model: job.modelPath.split('/').pop(),
        input_width: src.width,
        input_height: src.height,
        model_size: SIZE,
        inference_ms: Date.now() - started,
      },
    } satisfies BgRemoveJobOk);
  } catch (err) {
    parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies BgRemoveJobErr);
  }
})();
