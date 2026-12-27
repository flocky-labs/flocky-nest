/**
 * Providers `upscale_2x` / `upscale_4x` (doc 11 §11, P2) — Real-ESRGAN x4plus
 * qua @nesty/pipelines worker: tiled inference (256px, 16px overlap), 2× =
 * ×4 rồi area-downscale, output dims == input × scale chính xác (contract
 * verify hub), output PNG. Model qua ModelResolver (manifest pin sha256).
 */
import { readFile } from 'node:fs/promises';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import sharp from 'sharp';
import {
  extensionOf,
  type CapabilityProvider,
  type ProviderResult,
  type TaskContext,
} from '@nesty/nest-client';
import { ModelResolver } from './manifest.js';
import { resolveWorkerPath } from './bg-remove.js';
import type { UpscaleJobResult } from './upscale-worker.js';

export type { UpscaleJob, UpscaleJobResult } from './upscale-worker.js';

export interface UpscaleProviderOptions {
  resolver: ModelResolver;
  /** 2 hoặc 4 — capability upscale_2x / upscale_4x. */
  scale: 2 | 4;
  /** Model id trong manifest (mặc định real-esrgan-x4plus). */
  modelId?: string;
  capabilityId?: string;
  inputMaxMb?: number;
  tileSize?: number;
  overlap?: number;
}

/**
 * Ngân sách exec của catalog (staging seed 25/12): 2× = 300s, 4× = 900s.
 * KHÔNG ĐỔI catalog/pricing — chỉ dùng để chặn offer vượt ngân sách.
 */
function budgetMs(scale: 2 | 4): number {
  return scale === 2 ? 300_000 : 900_000;
}

/* ------------------------------------------------------------------------- */
/* Estimate calibrated từ đo THẬT — finding (2), wave nest-upgrade 27/12     */
/* ------------------------------------------------------------------------- */

/**
 * Đo thật trên flocky-infra-01 (CPU 4-core, 27/12) bằng
 * `scripts/measure-upscale-exec.mjs` — worker thật + model thật
 * real-esrgan-x4plus (pin manifest), PNG noise 0.43 B/px:
 *
 *   input         scale   exec      inference   s/MP-input
 *   480×360       2×      111.5s    105.0s      645
 *   640×480       2×      212.3s    204.8s      691
 *   480×360       4×      122.9s    116.6s      711
 *   960×720       2×      383.7s    374.4s      555   ← vượt budget 300s
 *
 * Ken E2E cùng host (ảnh mượt, 27/12): 480×360 2× = 73.8s (~427 s/MP) —
 * variance môi trường ~1.5× giữa các lần đo. Formula cũ 45s/MP (90s cho 4×)
 * lệch ~6–10× → 960×720 2× được ước ~36s, thật > 300s → nhận rồi
 * cancel-refund (finding gốc).
 *
 * Fit tuyến tính least-squares trên 3 điểm 2×: exec ≈ 35s + 510s/MP-input
 * (sai số −9%…+12% trên chính các điểm đo; sai số +10% so lần đo nhanh của
 * Ken). Inference luôn chạy ×4 nội bộ nên rate 4× ≈ 2× + encode nặng hơn.
 */
export const UPSCALE_EXEC_BASE_MS: Record<2 | 4, number> = { 2: 35_000, 4: 40_000 };
export const UPSCALE_EXEC_MS_PER_INPUT_MP: Record<2 | 4, number> = { 2: 510_000, 4: 530_000 };

/**
 * Hệ số an toàn hấp thụ variance môi trường: chỉ nhận offer khi
 * `est × 1.25 ≤ budget`. Với rate xấu nhất đo được (691 s/MP — điểm
 * 640×480), input tối đa chấp nhận 2× ≈ 0.40MP → 278s thực < 300s budget.
 */
export const UPSCALE_EXEC_SAFETY = 1.25;

/** Ước exec từ số megapixel INPUT (dims thật; lúc bid chỉ có chặn trên). */
export function upscaleExecEstimateMs(scale: 2 | 4, inputMegapixels: number): number {
  return Math.round(
    UPSCALE_EXEC_BASE_MS[scale] + inputMegapixels * UPSCALE_EXEC_MS_PER_INPUT_MP[scale],
  );
}

/**
 * Bytes/pixel tối thiểu "thực dụng" per format — để suy CHẶN TRÊN số pixel
 * từ bytes lúc bid (hub chỉ gửi bytes, không gửi dims). Đây là heuristic
 * chống nhận task vượt budget: ảnh photo-class PNG nén ≥ ~4 B/px, JPEG
 * ≥ ~0.5 B/px, WebP ≥ ~0.6 B/px; không suy được đuôi file thì 1.5 B/px.
 * Ảnh nén bất thường (line-art 0.2 B/px) sẽ lọt qua bid nhưng bị chặn
 * chắc chắn ở `execute()` khi dims thật đã biết (fail ngay trước compute).
 */
const MIN_BYTES_PER_PIXEL: Record<string, number> = { png: 4, jpg: 0.5, jpeg: 0.5, webp: 0.6 };
const DEFAULT_MIN_BYTES_PER_PIXEL = 1.5;

/** Chặn trên số megapixel input suy từ bytes của các file trong offer. */
export function bytesToUpperBoundMegapixels(
  inputs: { bytes: number; label?: string }[],
): number {
  const bytes = inputs.reduce((acc, input) => acc + input.bytes, 0);
  if (bytes <= 0) return 0;
  const ext = extensionOf(inputs.find((input) => input.label)?.label ?? '');
  const bpp = MIN_BYTES_PER_PIXEL[ext] ?? DEFAULT_MIN_BYTES_PER_PIXEL;
  return bytes / bpp / 1e6;
}

/** Ngân sách khả dụng cho estimate sau khi trừ safety margin. */
function usableBudgetMs(scale: 2 | 4): number {
  return budgetMs(scale) / UPSCALE_EXEC_SAFETY;
}

export function createUpscaleProvider(options: UpscaleProviderOptions): CapabilityProvider {
  const resolver = options.resolver;
  const scale = options.scale;
  const modelId = options.modelId ?? 'real-esrgan-x4plus';
  const entry = resolver.entry(modelId);
  const capabilityId = options.capabilityId ?? `upscale_${scale}x`;
  const inputMaxMb = options.inputMaxMb ?? 20;
  const budget = budgetMs(scale);

  return {
    capabilityId,
    contractVersion: '1',
    tools: [
      {
        name: 'real-esrgan-tiled',
        version: entry.version,
        models: [entry.file.replace(/\.onnx$/, '')],
      },
    ],
    accepts: { input_max_mb: inputMaxMb, formats: ['png', 'jpeg', 'webp'] },
    estimate: ({ offer }) => {
      // Calibrated theo đo thật (bảng hằng số ở đầu file). Lúc bid chưa có
      // dims (hub chỉ gửi bytes) → dùng CHẶN TRÊN MP từ bytes heuristic;
      // số trả về là số THẬT không cap — cap cũ 0.95×budget giấu task
      // vượt budget khiến hub định tuyến nhầm (finding 2, 27/12).
      const mpUpper = bytesToUpperBoundMegapixels(
        offer.inputs.map((input) => ({ bytes: input.bytes, label: input.name ?? input.file_id })),
      );
      return {
        est_wait_ms: 0,
        est_exec_ms: upscaleExecEstimateMs(scale, mpUpper),
        model_variant: entry.id,
      };
    },
    rejectsOffer: ({ estimate }) => {
      // REJECT NGAY LÚC NHẬN (không bid): ước vượt usable budget
      // (budget/1.25 safety) — thay vì nhận rồi cancel-refund giữa chừng.
      if (estimate.est_exec_ms <= usableBudgetMs(scale)) return null;
      return (
        `exec_budget_exceeded: estimated exec ${Math.round(estimate.est_exec_ms / 1000)}s ` +
        `exceeds usable budget ${Math.round(usableBudgetMs(scale) / 1000)}s ` +
        `of ${Math.round(budget / 1000)}s for ${capabilityId}`
      );
    },
    async execute(ctx: TaskContext): Promise<ProviderResult> {
      const input = ctx.inputs[0];
      if (!input) throw new Error(`upscale_${scale}x: missing input`);
      const started = Date.now();
      // Gate cuối với dims THẬT (đã tải input về): bytes → MP lúc bid chỉ là
      // heuristic — ảnh nén bất thường có thể lọt qua rejectsOffer. Vượt
      // usable budget → fail NGAY TRƯỚC KHI tính toán, không đốt CPU hàng
      // phút rồi mới deadline-abort (finding 2, 27/12).
      const srcMeta = await sharp(input.path).metadata();
      const mpExact = (((srcMeta.width ?? 0) as number) * ((srcMeta.height ?? 0) as number)) / 1e6;
      const exactEstMs = upscaleExecEstimateMs(scale, mpExact);
      if (exactEstMs > usableBudgetMs(scale)) {
        throw new Error(
          `exec_budget_exceeded: input ${srcMeta.width}x${srcMeta.height} ` +
            `(${mpExact.toFixed(2)}MP) estimated ${Math.round(exactEstMs / 1000)}s ` +
            `exceeds usable budget ${Math.round(usableBudgetMs(scale) / 1000)}s ` +
            `of ${Math.round(budget / 1000)}s for ${capabilityId}`,
        );
      }
      const resolved = await resolver.ensure(modelId);
      const outputPath = ctx.workDir + `/output-${scale}x.png`;
      const result = await runInWorker(
        {
          modelPath: resolved.path,
          inputPath: input.path,
          outputPath,
          scale,
          tileSize: options.tileSize,
          overlap: options.overlap,
        },
        ctx.signal,
      );
      if (!result.ok) throw new Error(`upscale_${scale}x: ${result.error}`);
      const data = await readFile(outputPath);

      // self_check: PNG hợp lệ + dims == input × scale chính xác (AC7/contract).
      let selfCheck: { passed: boolean; details?: string };
      try {
        const srcInfo = await sharp(input.path).metadata();
        const outInfo = await sharp(data).metadata();
        const expectW = (srcInfo.width ?? 0) * scale;
        const expectH = (srcInfo.height ?? 0) * scale;
        const exact = outInfo.width === expectW && outInfo.height === expectH;
        selfCheck = {
          passed: exact,
          details: `output ${outInfo.width}x${outInfo.height} expected ${expectW}x${expectH}`,
        };
      } catch (err) {
        selfCheck = {
          passed: false,
          details: `output is not a valid PNG: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      return {
        output: {
          data: new Uint8Array(data),
          filename: `output-${scale}x.png`,
          contentType: 'image/png',
        },
        metrics: { ...result.metrics, provider: entry.id, scale, total_ms: Date.now() - started },
        selfCheck,
      };
    },
  };
}

export type WorkerSpawner = (path: string, options: WorkerOptions) => Worker;

const defaultSpawn: WorkerSpawner = (path, options) => new Worker(path, options);

/** Lý do abort để ghim vào error task (deadline/.cancel/task_sync…). */
function abortReasonOf(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason.message;
  return reason !== undefined ? String(reason) : 'aborted';
}

/**
 * Spawn worker cho 1 job. ABORT = CANCEL HỢP TÁC, KHÔNG terminate():
 * onnxruntime có thể đang giữa native call — terminate giữa chừng xé
 * N-API env → Napi::Error → CRASH CẢ PROCESS daemon (finding 1, wave
 * nest-upgrade 27/12; repro script thấy std::terminate tại chỗ). Parent
 * gửi `{type:'cancel'}` — worker tự thoát tại checkpoint kế (sát nhất ≈ 1
 * lần session.run), promise reject NGAY để task fail sạch theo policy hiện
 * có (aborted + refund phía hub). `unref()` để daemon vẫn thoát được khi
 * stop dù zombie worker còn đang tính.
 */
export function runInWorker(
  job: {
    modelPath: string;
    inputPath: string;
    outputPath: string;
    scale: 2 | 4;
    tileSize?: number;
    overlap?: number;
  },
  signal: AbortSignal,
  spawn: WorkerSpawner = defaultSpawn,
): Promise<UpscaleJobResult> {
  const workerPath = resolveWorkerPath('upscale-worker');
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error(`upscale_${job.scale}x: aborted before it started`));
      return;
    }
    const worker = spawn(workerPath, { workerData: job });
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      try {
        worker.postMessage({ type: 'cancel' });
      } catch {
        // worker đã thoát — không còn gì để hủy
      }
      worker.unref();
      reject(new Error(`upscale_${job.scale}x: aborted (${abortReasonOf(signal)})`));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (msg: UpscaleJobResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      resolve(msg);
    });
    worker.once('error', (err: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      reject(err);
    });
    worker.once('exit', (code: number) => {
      signal.removeEventListener('abort', abort);
      if (!settled) reject(new Error(`upscale worker exited early (code ${code})`));
    });
  });
}
