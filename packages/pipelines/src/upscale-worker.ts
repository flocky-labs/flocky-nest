/**
 * upscale inference worker (worker_threads) — Real-ESRGAN x4 qua
 * onnxruntime-node, tiled (256px, 16px overlap) để bound RAM (doc 11 §11):
 * - model luôn ×4; upscale_2x = chạy ×4 rồi area-downscale 0.5.
 * - Pad input lên bội 8 (conv stride an toàn) rồi crop output về đúng
 *   W*scale × H*scale — "dims × scale chính xác" là contract verify hub.
 * - Alpha input được giữ riêng: RGB qua model, alpha resample bằng sharp.
 * Output PNG (catalog formats_out có png).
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

/** Model scale cố định của real-esrgan-x4plus. */
const MODEL_SCALE = 4;

void (async () => {
  const job = workerData as UpscaleJob;
  try {
    if (!existsSync(job.modelPath)) throw new Error(`model_not_found: ${job.modelPath}`);
    const started = Date.now();
    const tileSize = job.tileSize ?? 256;
    const overlap = job.overlap ?? 16;

    const session = await InferenceSession.create(job.modelPath);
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
        const winW = Math.min(sw, wPad - sx) + padR;
        const winH = Math.min(sh, hPad - sy) + padB;
        const plane = winW * winH;
        const nchw = new Float32Array(3 * plane);
        for (let i = 0; i < plane; i++) {
          nchw[i] = (winBuf[i * 3] ?? 0) / 255;
          nchw[plane + i] = (winBuf[i * 3 + 1] ?? 0) / 255;
          nchw[2 * plane + i] = (winBuf[i * 3 + 2] ?? 0) / 255;
        }
        const t0 = Date.now();
        const results = await session.run({ [inputName]: new Tensor('float32', nchw, [1, 3, winH, winW]) });
        inferenceMs += Date.now() - t0;
        const output = results[session.outputNames[0] ?? ''];
        if (!output) throw new Error('model_has_no_output');
        const oData = output.data as Float32Array;
        const oPlane = (output.dims as number[])[2]! * (output.dims as number[])[3]!;
        // Ghi phần core (bỏ overlap ring): nguồn core bắt đầu tại (tx,ty) —
        // trong cửa sổ tại (tx-sx, ty-sy); output ×MODEL_SCALE.
        const ox0 = (tx - sx) * MODEL_SCALE;
        const oy0 = (ty - sy) * MODEL_SCALE;
        for (let y = 0; y < chh * MODEL_SCALE; y++) {
          const rowIn = oy0 + y;
          if (rowIn >= outH) break;
          for (let x = 0; x < cw * MODEL_SCALE; x++) {
            const colIn = ox0 + x;
            if (colIn >= outW) break;
            const si = rowIn * oPlane + colIn;
            const di = ((ty * MODEL_SCALE + y) * outW + (tx * MODEL_SCALE + x)) * 3;
            out[di] = Math.round(Math.max(0, Math.min(255, (oData[si] ?? 0) * 255)));
            out[di + 1] = Math.round(Math.max(0, Math.min(255, (oData[oPlane + si] ?? 0) * 255)));
            out[di + 2] = Math.round(Math.max(0, Math.min(255, (oData[2 * oPlane + si] ?? 0) * 255)));
          }
        }
        tiles += 1;
      }
    }

    // Crop về đúng w*scale × h*scale rồi ghép alpha (nếu input có alpha).
    const targetW = w * job.scale;
    const targetH = h * job.scale;
    let finalPng: Buffer;
    const rgbCropped = sharp(out, { raw: { width: outW, height: outH, channels: 3 } })
      .extract({ left: 0, top: 0, width: targetW, height: targetH });
    if (meta.hasAlpha) {
      const alphaBuf = await sharp(job.inputPath)
        .extractChannel('alpha')
        .resize(targetW, targetH, { kernel: 'cubic', fit: 'fill' })
        .raw()
        .toBuffer();
      const joinChannel = await sharp(
        await rgbCropped.removeAlpha().raw().toBuffer(),
        { raw: { width: targetW, height: targetH, channels: 3 } },
      )
        .joinChannel(alphaBuf, { raw: { width: targetW, height: targetH, channels: 1 } })
        .png({ compressionLevel: 6 })
        .toBuffer();
      finalPng = joinChannel;
    } else {
      finalPng = await rgbCropped.png({ compressionLevel: 6 }).toBuffer();
    }
    if (job.scale !== MODEL_SCALE) {
      // upscale_2x: ×4 rồi area-downscale 0.5 (doc 11 §11).
      finalPng = await sharp(finalPng)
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
    parentPort?.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies UpscaleJobErr);
  }
})();
