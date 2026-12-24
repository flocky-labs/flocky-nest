import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { PNG } from 'pngjs';
import type {
  CapabilityProvider,
  ProviderResult,
  TaskContext,
} from '@nesty/nest-client';
import type { BgRemoveJobResult } from './worker.js';

export type { BgRemoveJob, BgRemoveJobResult } from './worker.js';

export interface BgRemoveProviderOptions {
  /**
   * Đường dẫn model .onnx. Mặc định: models/u2netp.onnx bundle cùng package
   * (placeholder — Nolan chốt model chính thức u2net/isnet sau, #46).
   */
  modelPath?: string;
  /** Cạnh vuông đầu vào của model (u2netp = 320). */
  modelSize?: number;
  capabilityId?: string;
  /** MB tối đa cho một input (mặc định 25, khớp mock provider). */
  inputMaxMb?: number;
}

/** Đường dẫn model bundle mặc định — resolve từ vị trí file này (dist/ hoặc src/). */
export function defaultModelPath(): string {
  const url = new URL('../models/u2netp.onnx', import.meta.url);
  const p = fileURLToPath(url);
  // tsx chạy trực tiếp src/*.ts — URL vẫn resolve đúng về <pkg>/models
  return p;
}

/**
 * Provider `bg_remove` thật (NESTY-AC3, D9): tách nền ảnh bằng u2netp
 * qua @onnxruntime-node. Inference chạy trong worker_threads riêng để
 * không block event loop của NestClient; model .onnx bundle cùng app,
 * KHÔNG tải runtime lúc chạy.
 *
 * Input: PNG (materialized + verify sha256 bởi NestClient trước khi gọi).
 * Output: PNG cùng kích thước, alpha = mask từ model.
 * Temp: file output nằm trong workDir của task — NestClient xoá sau settle/abort.
 */
export function createBgRemoveProvider(options: BgRemoveProviderOptions = {}): CapabilityProvider {
  const modelPath = options.modelPath ?? defaultModelPath();
  const modelSize = options.modelSize ?? 320;
  const capabilityId = options.capabilityId ?? 'bg_remove';
  const inputMaxMb = options.inputMaxMb ?? 25;
  const modelBasename = modelPath.split(/[\\/]/).pop() ?? 'model.onnx';

  return {
    capabilityId,
    contractVersion: '1.0',
    tools: [{ name: 'u2netp', version: '0.1.0', models: [modelBasename.replace(/\.onnx$/, '')] }],
    accepts: { input_max_mb: inputMaxMb, formats: ['png'] },
    estimate: ({ offer }) => ({
      // ~nhẹ: 1 frame 320² inference + decode/encode PNG — scale theo bytes đầu vào.
      est_wait_ms: 0,
      est_exec_ms: 1_000 + Math.floor(offer.inputs.reduce((acc, i) => acc + i.bytes, 0) / 5_000),
      model_variant: modelBasename.replace(/\.onnx$/, ''),
    }),
    async execute(ctx: TaskContext): Promise<ProviderResult> {
      const input = ctx.inputs[0];
      if (!input) throw new Error('bg_remove: missing input');
      const started = Date.now();
      const outputPath = ctx.workDir + '/output.png';
      const result = await runInWorker(
        { modelPath, inputPath: input.path, outputPath, modelSize },
        ctx.signal,
      );
      if (!result.ok) throw new Error(`bg_remove: ${result.error}`);
      const data = await readFile(outputPath);

      // self_check: output phải là PNG hợp lệ, cùng kích thước input, có kênh alpha.
      let selfCheck: { passed: boolean; details?: string };
      try {
        const src = PNG.sync.read(readFileSync(input.path));
        const png = PNG.sync.read(data);
        const hasAlpha = png.data.length === png.width * png.height * 4;
        const sameSize = png.width === src.width && png.height === src.height;
        selfCheck = {
          passed: hasAlpha && sameSize,
          details: `output ${png.width}x${png.height} alpha=${hasAlpha} same_size=${sameSize}`,
        };
      } catch (err) {
        selfCheck = { passed: false, details: `output is not a valid PNG: ${err instanceof Error ? err.message : String(err)}` };
      }

      return {
        output: { data, filename: 'output.png', contentType: 'image/png' },
        metrics: { ...result.metrics, provider: 'u2netp', total_ms: Date.now() - started },
        selfCheck,
      };
    },
  };
}

/** Spawn worker cho 1 job; abort → terminate. Model load trong worker (lazy). */
function runInWorker(job: {
  modelPath: string;
  inputPath: string;
  outputPath: string;
  modelSize: number;
}, signal: AbortSignal): Promise<BgRemoveJobResult> {
  const workerPath = resolveWorkerPath();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('bg_remove: aborted before it started'));
      return;
    }
    const worker = new Worker(workerPath, { workerData: job });
    let settled = false;
    const abort = () => {
      if (!settled) void worker.terminate();
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (msg: BgRemoveJobResult) => {
      settled = true;
      signal.removeEventListener('abort', abort);
      resolve(msg);
    });
    worker.once('error', (err) => {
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
 * Vị trí worker script: dist chạy thường → dist/worker.js; tsx chạy trực tiếp
 * src → src/worker.ts (tsx không emit ra đĩa nên phải fallback).
 */
function resolveWorkerPath(): string {
  const candidate = fileURLToPath(new URL('./worker.js', import.meta.url));
  if (existsSync(candidate)) return candidate;
  return candidate.replace(/\.js$/, '.ts');
}
