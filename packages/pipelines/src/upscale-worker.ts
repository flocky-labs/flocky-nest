/**
 * upscale inference worker (worker_threads) — Real-ESRGAN x4plus qua
 * onnxruntime-node, tiled (256px, 16px overlap) để bound RAM (doc 11 §11):
 * - model luôn ×4; upscale_2x = chạy ×4 rồi area-downscale 0.5.
 * - Pad input lên bội 8 (conv stride an toàn) rồi crop output về đúng
 *   W*scale × H*scale — "dims × scale chính xác" là contract verify hub.
 * - Alpha input được giữ riêng: RGB qua model, alpha resample bằng sharp.
 * Output PNG (catalog formats_out có png).
 *
 * CANCEL HỢP TÁC (finding 1, wave nest-upgrade 27/12): parent KHÔNG BAO GIỜ
 * gọi worker.terminate() khi abort — onnxruntime đang giữa native call thì
 * terminate xé N-API env → Napi::Error → CRASH CẢ PROCESS daemon. Thay vào
 * đó parent gửi `{type:'cancel'}` qua postMessage; worker tự kiểm tại các
 * checkpoint (trước mỗi tile inference — cửa sổ phản hồi ≈ 1 tile, và trước
 * pha encode cuối) rồi tự thoát sạch. File này TỰ CHỨA logic cancel (không
 * import relative module) — worker chạy dạng .ts thuần không có loader để
 * resolve relative import (vitest/ts fallback).
 */
import { existsSync, writeFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';

export interface UpscaleJob {
  modelPath: string;
  inputPath: string;
  outputPath: string;
  /** Scale mong muốn của job: 2 hoặc 4 (model nội bộ luôn chạy ×4). */
  scale: 2 | 4;
  /** Cạnh tile inference nguồn (mặc định 256). */
  tileSize?: number;
  /** Overlap giữa các tile (mặc định 16). */
  overlap?: number;
}

export interface UpscaleJobOk {
  ok: true;
  bytes: number;
  metrics: Record<string, unknown>;
}

export interface UpscaleJobErr {
  ok: false;
  error: string;
}

export type UpscaleJobResult = UpscaleJobOk | UpscaleJobErr;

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
  parentPort?.postMessage({ ok: false, error: 'cancelled' } satisfies UpscaleJobErr);
  parentPort?.removeAllListeners('message');
  parentPort?.close();
}
/* -------------------------------------------------------------------------- */

/** Model scale cố định của real-esrgan-x4plus. */
const MODEL_SCALE = 4;

/** CR1c: đọc index có kiểm — không bao giờ đọc OOB "âm thầm" thành 0. */
function readByte(buf: Buffer, i: number): number {
  if (i < 0 || i >= buf.length) throw new Error(`buffer_oob: ${i}/${buf.length}`);
  return buf[i]!;
}

function readFloat(buf: Float32Array, i: number): number {
  if (i < 0 || i >= buf.length) throw new Error(`tensor_oob: ${i}/${buf.length}`);
  return buf[i]!;
}

function clampByte(v: number): number {
  return Math.round(Math.max(0, Math.min(255, v)));
}

void (async () => {
  const job = workerData as UpscaleJob;
  try {
    if (!existsSync(job.modelPath)) throw new Error(`model_not_found: ${job.modelPath}`);
    const started = Date.now();
    const tileSize = job.tileSize ?? 256;
    const overlap = job.overlap ?? 16;
    checkCancelled();

    const session = await InferenceSession.create(job.modelPath);
    checkCancelled();
    const inputName = session.inputNames[0];
    if (!inputName) throw new Error('model_has_no_input');

    const base = sharp(job.inputPath);
    const meta = await base.metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    if (!w || !h) throw new Error('input_has_no_dimensions');

    // RGB thẳng qua model; alpha resample riêng (model là 3 kênh).
    const rgb = await sharp(job.inputPath)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const ch = rgb.info.channels; // 3
    // Pad dims lên bội 8 khi cần (conv stride an toàn) — crop sau khi upscale.
    const wPad = Math.ceil(w / 8) * 8;
    const hPad = Math.ceil(h / 8) * 8;
    let rgbBuf: Buffer;
    if (wPad !== w || hPad !== h) {
      rgbBuf = await sharp(rgb.data, { raw: { width: w, height: h, channels: 3 } })
        .extend({ top: 0, bottom: hPad - h, left: 0, right: wPad - w, background: { r: 255, g: 255, b: 255 } })
        .raw()
        .toBuffer();
    } else {
      rgbBuf = rgb.data;
    }

    const outW = wPad * MODEL_SCALE;
    const outH = hPad * MODEL_SCALE;
    const out = Buffer.alloc(outW * outH * 3);

    let tiles = 0;
    let inferenceMs = 0;
    const step = tileSize - 2 * overlap;
    for (let ty = 0; ty < hPad; ty += step) {
      for (let tx = 0; tx < wPad; tx += step) {
        const cw = Math.min(step, wPad - tx);
        const chh = Math.min(step, hPad - ty);
        // Cửa sổ nguồn: core + overlap (edge-clamp ở biên ảnh).
        const sx = Math.max(0, tx - overlap);
        const sy = Math.max(0, ty - overlap);
        const ex = Math.min(wPad, tx + cw + overlap);
        const ey = Math.min(hPad, ty + chh + overlap);
        const sw = ex - sx;
        const sh = ey - sy;
        // Đảm bảo cửa sổ đủ lớn (pad trắng nếu tile sát biên).
        const padR = sx + sw > wPad ? 0 : overlap;
        const padB = sy + sh > hPad ? 0 : overlap;
        const win = sharp(rgbBuf, { raw: { width: wPad, height: hPad, channels: 3 } })
          .extract({ left: sx, top: sy, width: Math.min(sw, wPad - sx), height: Math.min(sh, hPad - sy) })
          .extend({ right: padR, bottom: padB, background: { r: 255, g: 255, b: 255 } })
          .raw()
          .toBuffer();
        const winBuf = await win;
        checkCancelled();
        const winW = Math.min(sw, wPad - sx) + padR;
        const winH = Math.min(sh, hPad - sy) + padB;
        const plane = winW * winH;
        const nchw = new Float32Array(3 * plane);
        for (let i = 0; i < plane; i++) {
          nchw[i] = readByte(winBuf, i * 3) / 255;
          nchw[plane + i] = readByte(winBuf, i * 3 + 1) / 255;
          nchw[2 * plane + i] = readByte(winBuf, i * 3 + 2) / 255;
        }
        const t0 = Date.now();
        const results = await session.run({ [inputName]: new Tensor('float32', nchw, [1, 3, winH, winW]) });
        inferenceMs += Date.now() - t0;
        const output = results[session.outputNames[0] ?? ''];
        if (!output) throw new Error('model_has_no_output');
        const oData = output.data as Float32Array;
        const oDims = output.dims as number[];
        if (oDims.length !== 4 || oDims[0] !== 1 || oDims[1] !== 3) {
          throw new Error(`model_output_unexpected_shape: ${oDims.join('x')}`);
        }
        const oH = oDims[2]!;
        const oW = oDims[3]!;
        const oPlane = oH * oW;
        // Ghi phần core (bỏ overlap ring): nguồn core bắt đầu tại (tx,ty) —
        // trong cửa sổ tại (tx-sx, ty-sy); output ×MODEL_SCALE.
        const ox0 = (tx - sx) * MODEL_SCALE;
        const oy0 = (ty - sy) * MODEL_SCALE;
        for (let y = 0; y < chh * MODEL_SCALE; y++) {
          const rowIn = oy0 + y;
          if (rowIn >= outH || rowIn >= oH) break;
          for (let x = 0; x < cw * MODEL_SCALE; x++) {
            const colIn = ox0 + x;
            if (colIn >= outW || colIn >= oW) break;
            // CR1a: row stride là oW (layout NCHW [1,3,H,W]), KHÔNG phải
            // plane size oH*oW — stride sai đọc xuyên sang plane kênh kế/OOB
            // → output gần như đen.
            const si = rowIn * oW + colIn;
            if (si < 0 || si + 2 * oPlane >= oData.length) {
              throw new Error(`model_output_oob: ${si}/${oData.length}`);
            }
            const di = ((ty * MODEL_SCALE + y) * outW + (tx * MODEL_SCALE + x)) * 3;
            out[di] = clampByte(readFloat(oData, si) * 255);
            out[di + 1] = clampByte(readFloat(oData, oPlane + si) * 255);
            out[di + 2] = clampByte(readFloat(oData, 2 * oPlane + si) * 255);
          }
        }
        tiles += 1;
      }
    }

    // Crop pad về FULL ảnh ×4 (w*4 × h*4) trước — upscale_2x resize từ full
    // image về w*2 × h*2, KHÔNG quarter-crop góc trái-trên (CR1b).
    checkCancelled();
    const targetW = w * job.scale;
    const targetH = h * job.scale;
    let finalPng: Buffer;
    if (meta.hasAlpha) {
      const alphaBuf = await sharp(job.inputPath)
        .extractChannel('alpha')
        .resize(targetW, targetH, { kernel: 'cubic', fit: 'fill' })
        .raw()
        .toBuffer();
      // RGB về target dims TRƯỚC khi join alpha (scale 2 = ×4 rồi
      // area-downscale 0.5 theo doc 11 §11; scale 4 resize là no-op dims).
      const rgbTarget = await sharp(out, { raw: { width: outW, height: outH, channels: 3 } })
        .extract({ left: 0, top: 0, width: w * MODEL_SCALE, height: h * MODEL_SCALE })
        .resize(targetW, targetH, { kernel: 'cubic', fit: 'fill' })
        .raw()
        .toBuffer();
      finalPng = await sharp(rgbTarget, { raw: { width: targetW, height: targetH, channels: 3 } })
        .joinChannel(alphaBuf, { raw: { width: targetW, height: targetH, channels: 1 } })
        .png({ compressionLevel: 6 })
        .toBuffer();
    } else {
      finalPng = await sharp(out, { raw: { width: outW, height: outH, channels: 3 } })
        .extract({ left: 0, top: 0, width: w * MODEL_SCALE, height: h * MODEL_SCALE })
        .resize(targetW, targetH, { kernel: 'cubic', fit: 'fill' })
        .png({ compressionLevel: 6 })
        .toBuffer();
    }
    writeFileSync(job.outputPath, finalPng);
    parentPort?.postMessage({
      ok: true,
      bytes: finalPng.byteLength,
      metrics: {
        model: job.modelPath.split(/[\\/]/).pop(),
        input_width: w,
        input_height: h,
        output_width: targetW,
        output_height: targetH,
        tiles,
        inference_ms: inferenceMs,
      },
    } satisfies UpscaleJobOk);
  } catch (err) {
    if (err instanceof JobCancelled) {
      finishCancelled();
      return;
    }
    parentPort?.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies UpscaleJobErr);
  } finally {
    // Message listener không còn việc — đóng port để thread thoát sạch.
    parentPort?.removeAllListeners('message');
    parentPort?.close();
  }
})();
