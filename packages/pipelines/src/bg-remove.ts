/**
 * Provider `bg_remove` (doc 11 §11, P1) — ISNet salient-object segmentation
 * qua @nesty/pipelines worker: onnxruntime-node in worker_threads, output
 * PNG RGBA same-dims + alpha từ mask (đạt chuẩn verify hub: png + alpha +
 * dims == input). Model path đến từ ModelResolver (manifest pin sha256 —
 * verify trước khi load, doc 11 §11; hiện chạy bằng fixture dev/E2E).
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import sharp from 'sharp';
import type { CapabilityProvider, ProviderResult, TaskContext } from '@nesty/nest-client';
import { ModelResolver } from './manifest.js';
import type { BgRemoveJobResult } from './bg-remove-worker.js';

export type { BgRemoveJob, BgRemoveJobResult } from './bg-remove-worker.js';

export interface BgRemovePipelinesOptions {
  resolver: ModelResolver;
  /** Model id trong manifest (mặc định isnet-general-use). */
  modelId?: string;
  /** Cạnh vuông model (isnet 1024) — override entry.config.input_size khi set. */
  modelSize?: number;
  capabilityId?: string;
  inputMaxMb?: number;
}

/** Cạnh vuông mặc định theo model id (doc 11: isnet 1024; fixture nhỏ hơn). */
function defaultModelSize(modelId: string): number {
  if (modelId.includes('isnet')) return 1024;
  if (modelId.includes('u2netp')) return 320;
  return 1024;
}

export function createBgRemoveProvider(options: BgRemovePipelinesOptions): CapabilityProvider {
  const resolver = options.resolver;
  const modelId = options.modelId ?? 'isnet-general-use';
  const entry = resolver.entry(modelId);
  const modelSize = options.modelSize ?? entry.config?.input_size ?? defaultModelSize(modelId);
  const capabilityId = options.capabilityId ?? 'bg_remove';
  const inputMaxMb = options.inputMaxMb ?? 20;

  return {
    capabilityId,
    contractVersion: '1',
    tools: [
      {
        name: 'salient-object-segmentation',
        version: entry.version,
        models: [entry.file.replace(/\.onnx$/, '')],
      },
    ],
    accepts: { input_max_mb: inputMaxMb, formats: ['png', 'jpeg', 'webp'] },
    estimate: ({ offer }) => {
      // ISNet CPU 2–8s/image (doc 11) + decode/encode — est theo bytes, không vượt budget 60s.
      const bytes = offer.inputs.reduce((acc, i) => acc + i.bytes, 0);
      const est = 4_000 + Math.floor(bytes / 3_000);
      return { est_wait_ms: 0, est_exec_ms: Math.min(est, 55_000), model_variant: entry.id };
    },
    async execute(ctx: TaskContext): Promise<ProviderResult> {
      const input = ctx.inputs[0];
      if (!input) throw new Error('bg_remove: missing input');
      const started = Date.now();
      const resolved = await resolver.ensure(modelId);
      const outputPath = ctx.workDir + '/output.png';
      const result = await runInWorker(
        { modelPath: resolved.path, inputPath: input.path, outputPath, modelSize },
        ctx.signal,
      );
      if (!result.ok) throw new Error(`bg_remove: ${result.error}`);
      const data = await readFile(outputPath);

      // self_check: PNG RGBA hợp lệ, cùng kích thước input, có kênh alpha thật.
      let selfCheck: { passed: boolean; details?: string };
      try {
        const srcInfo = await sharp(input.path).metadata();
        const outInfo = await sharp(data).metadata();
        const alpha = outInfo.hasAlpha === true;
        const sameSize = outInfo.width === srcInfo.width && outInfo.height === srcInfo.height;
        selfCheck = {
          passed: alpha && sameSize,
          details: `output ${outInfo.width}x${outInfo.height} alpha=${alpha} same_size=${sameSize}`,
        };
      } catch (err) {
        selfCheck = {
          passed: false,
          details: `output is not a valid PNG: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      return {
        output: { data: new Uint8Array(data), filename: 'output.png', contentType: 'image/png' },
        metrics: { ...result.metrics, provider: entry.id, total_ms: Date.now() - started },
        selfCheck,
      };
    },
  };
}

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
 * nest-upgrade 27/12). Parent gửi `{type:'cancel'}` — worker tự thoát tại
 * checkpoint kế (isnet: sát nhất là ngay sau session.run — cửa sổ zombie
 * tối đa ~10s trên CPU 4-core), promise reject NGAY để task fail sạch theo
 * policy hiện có. `unref()` để daemon vẫn thoát được khi stop dù worker
 * zombie còn tính. Model load trong worker (lazy).
 */
export function runInWorker(
  job: { modelPath: string; inputPath: string; outputPath: string; modelSize: number },
  signal: AbortSignal,
  spawn: (path: string, options: WorkerOptions) => Worker = (path, options) =>
    new Worker(path, options),
): Promise<BgRemoveJobResult> {
  const workerPath = resolveWorkerPath('bg-remove-worker');
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('bg_remove: aborted before it started'));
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
      reject(new Error(`bg_remove: aborted (${abortReasonOf(signal)})`));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (msg: BgRemoveJobResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      resolve(msg);
    });
    worker.once('error', (err) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      reject(err);
    });
    worker.once('exit', (code) => {
      signal.removeEventListener('abort', abort);
      if (!settled) reject(new Error(`bg_remove worker exited early (code ${code})`));
    });
  });
}

/**
 * Vị trí worker script: dist chạy thường → dist/<name>.js; tsx chạy trực tiếp
 * src → src/<name>.ts (tsx không emit ra đĩa nên phải fallback).
 */
export function resolveWorkerPath(name: string): string {
  const candidate = fileURLToPath(new URL(`./${name}.js`, import.meta.url));
  if (existsSync(candidate)) return candidate;
  return candidate.replace(/\.js$/, '.ts');
}
