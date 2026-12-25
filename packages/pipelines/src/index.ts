/**
 * @nesty/pipelines — paid pipeline workers (doc 11 §11, Phase 2):
 * - `createBgRemoveProvider`   → capability `bg_remove` (ISNet, PNG cutout)
 * - `createUpscaleProvider`    → capability `upscale_2x` / `upscale_4x`
 * - `ModelResolver`            → manifest sha256-pinned model loading
 * - `createPipelinesProviders` → cả 3 providers cho một nest (CLI/desktop)
 */
export {
  ModelError,
  ModelResolver,
  parseManifest,
  readManifestFile,
  sha256FileBytes,
  type ModelEntry,
  type ModelManifest,
  type ModelResolverOptions,
  type PipelineId,
  type ResolvedModel,
} from './manifest.js';
export {
  buildFixtureManifest,
  buildUpscale4xOnnxBytes,
  fixtureDir,
  FIXTURE_BG_REMOVE_ID,
  FIXTURE_UPSCALE_ID,
} from './fixtures.js';
export {
  createBgRemoveProvider,
  resolveWorkerPath,
  type BgRemoveJob,
  type BgRemoveJobResult,
  type BgRemovePipelinesOptions,
} from './bg-remove.js';
export {
  createUpscaleProvider,
  type UpscaleJob,
  type UpscaleJobResult,
  type UpscaleProviderOptions,
} from './upscale.js';
export type { CapabilityProvider } from '@nesty/nest-client';
import type { CapabilityProvider } from '@nesty/nest-client';
import { createBgRemoveProvider } from './bg-remove.js';
import { createUpscaleProvider } from './upscale.js';
import type { ModelResolver } from './manifest.js';

export interface PipelinesOptions {
  resolver: ModelResolver;
  inputMaxMb?: number;
  /** Bật/tắt từng capability (mặc định cả 3). */
  enable?: { bg_remove?: boolean; upscale_2x?: boolean; upscale_4x?: boolean };
  /** Override tile cho upscale (mặc định 256/16 — doc 11 §11). */
  upscale?: { tileSize?: number; overlap?: number };
  /** Override model id trong manifest (mặc định isnet + real-esrgan). */
  models?: { bg_remove?: string; upscale?: string };
}

/** Cả 3 pipeline capabilities của catalog staging (bg_remove/upscale_2x/upscale_4x). */
export function createPipelinesProviders(options: PipelinesOptions): CapabilityProvider[] {
  const enable = options.enable ?? {};
  const providers: CapabilityProvider[] = [];
  if (enable.bg_remove !== false) {
    providers.push(
      createBgRemoveProvider({
        resolver: options.resolver,
        ...(options.inputMaxMb !== undefined ? { inputMaxMb: options.inputMaxMb } : {}),
        ...(options.models?.bg_remove ? { modelId: options.models.bg_remove } : {}),
      }),
    );
  }
  if (enable.upscale_2x !== false) {
    providers.push(
      createUpscaleProvider({
        resolver: options.resolver,
        scale: 2,
        ...(options.inputMaxMb !== undefined ? { inputMaxMb: options.inputMaxMb } : {}),
        ...(options.upscale?.tileSize !== undefined ? { tileSize: options.upscale.tileSize } : {}),
        ...(options.upscale?.overlap !== undefined ? { overlap: options.upscale.overlap } : {}),
        ...(options.models?.upscale ? { modelId: options.models.upscale } : {}),
      }),
    );
  }
  if (enable.upscale_4x !== false) {
    providers.push(
      createUpscaleProvider({
        resolver: options.resolver,
        scale: 4,
        ...(options.inputMaxMb !== undefined ? { inputMaxMb: options.inputMaxMb } : {}),
        ...(options.upscale?.tileSize !== undefined ? { tileSize: options.upscale.tileSize } : {}),
        ...(options.upscale?.overlap !== undefined ? { overlap: options.upscale.overlap } : {}),
        ...(options.models?.upscale ? { modelId: options.models.upscale } : {}),
      }),
    );
  }
  return providers;
}
