/**
 * Providers `upscale_2x` / `upscale_4x` (doc 11 §11, P2) — Real-ESRGAN x4plus
 * qua @nesty/pipelines worker: tiled inference (256px, 16px overlap), 2× =
 * ×4 rồi area-downscale, output dims == input × scale chính xác (contract
 * verify hub), output PNG. Model qua ModelResolver (manifest pin sha256).
 */
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import type { CapabilityProvider, ProviderResult, TaskContext } from '@nesty/nest-client';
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

/** Ngân sách exec của catalog (staging seed 25/12): 2× = 300s, 4× = 900s. */
function budgetMs(scale: 2 | 4): number {
  return scale === 2 ? 300_000 : 900_000;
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
      // CPU target ≤3min/1MP ở ×4 (doc 11); 2× tốn cùng inference (+downscale nhẹ).
      const bytes = offer.inputs.reduce((acc, i) => acc + i.bytes, 0);
      const megapixels = Math.max(0.25, (bytes / (3.5 * 1024 * 1024)) | 0); // ~3.5MB ≈ 1MP RGB
      const perMpMs = scale === 2 ? 45_000 : 90_000;
      const est = 5_000 + megapixels * perMpMs;
      return {
        est_wait_ms: 0,
        est_exec_ms: Math.min(est, Math.floor(budget * 0.95)),
        model_variant: entry.id,
      };
    },
    async execute(ctx: TaskContext): Promise<ProviderResult> {
      const input = ctx.inputs[0];
      if (!input) throw new Error(`upscale_${scale}x: missing input`);
      const started = Date.now();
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

function runInWorker(
  job: {
    modelPath: string;
    inputPath: string;
    outputPath: string;
    scale: 2 | 4;
    tileSize?: number;
    overlap?: number;
  },
  signal: AbortSignal,
): Promise<UpscaleJobResult> {
  const workerPath = resolveWorkerPath('upscale-worker');
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error(`upscale_${job.scale}x: aborted before it started`));
      return;
    }
    const worker = new Worker(workerPath, { workerData: job });
    let settled = false;
    const abort = () => {
      if (!settled) void worker.terminate();
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (msg: UpscaleJobResult) => {
      settled = true;
      signal.removeEventListener('abort', abort);
      resolve(msg);
    });
    worker.once('error', (err: Error) => {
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
