/**
 * Model manifest + resolver — doc 11 §11 (LOCKED v0.2):
 * - `manifest.json` sống trong repo nesty-app, đổi chỉ qua PR review (PR = trust
 *   gate, pin `{id, version, sha256, bytes, upstream_source}` per model).
 * - Nest chỉ tải model từ CDN (`cdn.nolanle.dev` → R2 `flocky-models`) — Hugging
 *   Face KHÔNG BAO GIỜ được fetch lúc runtime (supply-chain rule).
 * - Trước khi load: verify sha256 + bytes — lệch → fail job, không silent swap.
 * - v0.2: production models còn `pending` (bucket flocky-models + release CI
 *   pin-then-upload chưa chạy). Dev/E2E dùng fixture models qua manifest riêng.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

export type PipelineId = 'bg_remove' | 'upscale';

export interface ModelEntry {
  id: string;
  pipeline: PipelineId;
  version: string;
  /** hex lowercase sha256 của file model — pin khớp chính xác byte. */
  sha256: string;
  bytes: number;
  /** Tên file trong layout content-addressed, vd `isnet-general-use.onnx`. */
  file: string;
  upstream_source: string;
  /** `pinned` = sha256 đã verify trên file thật; `pending` = chưa pin, resolver từ chối. */
  status: 'pinned' | 'pending';
  /** Cấu hình inference riêng per model (vd cạnh vuông đầu vào của ISNet). */
  config?: { input_size?: number };
}

export interface ModelManifest {
  manifest_version: 1;
  models: ModelEntry[];
}

export interface ResolvedModel {
  path: string;
  entry: ModelEntry;
}

export interface ModelResolverOptions {
  manifest: ModelManifest;
  /** Dir chứa file model cục bộ (dev/fixtures/packaged bundle) — ưu tiên hơn CDN. */
  localDir?: string;
  /** Base CDN, vd `https://cdn.nolanle.dev/models` — dùng khi không có localDir. */
  cdnBase?: string | null;
  /** Cache dir cho model tải từ CDN (app data dir / `~/.nesty/models`). */
  cacheDir?: string;
  fetch?: typeof globalThis.fetch;
}

export class ModelError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
  }
}

export function sha256FileBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Đọc + parse tối thiểu một manifest.json (fail-closed trên shape lạ). */
export function parseManifest(raw: string): ModelManifest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ModelError('MANIFEST_INVALID', 'manifest.json is not valid JSON');
  }
  const obj = data as { manifest_version?: unknown; models?: unknown };
  if (obj.manifest_version !== 1 || !Array.isArray(obj.models)) {
    throw new ModelError('MANIFEST_INVALID', 'manifest must be {manifest_version: 1, models: [...]}');
  }
  const models: ModelEntry[] = [];
  for (const item of obj.models as Record<string, unknown>[]) {
    if (
      typeof item.id !== 'string' ||
      (item.pipeline !== 'bg_remove' && item.pipeline !== 'upscale') ||
      typeof item.version !== 'string' ||
      typeof item.sha256 !== 'string' ||
      typeof item.bytes !== 'number' ||
      typeof item.file !== 'string' ||
      typeof item.upstream_source !== 'string' ||
      (item.status !== 'pinned' && item.status !== 'pending')
    ) {
      throw new ModelError('MANIFEST_INVALID', `bad model entry: ${JSON.stringify(item).slice(0, 120)}`);
    }
    models.push({
      id: item.id,
      pipeline: item.pipeline,
      version: item.version,
      sha256: item.sha256.toLowerCase(),
      bytes: item.bytes,
      file: item.file,
      upstream_source: item.upstream_source,
      status: item.status,
      ...(item.config && typeof item.config === 'object' ? { config: item.config as ModelEntry['config'] } : {}),
    });
  }
  return { manifest_version: 1, models };
}

export async function readManifestFile(filePath: string): Promise<ModelManifest> {
  return parseManifest(await readFile(filePath, 'utf8'));
}

async function verifyFile(filePath: string, entry: ModelEntry): Promise<void> {
  const info = await stat(filePath);
  if (info.size !== entry.bytes) {
    throw new ModelError(
      'MODEL_SIZE_MISMATCH',
      `${entry.id}: expected ${entry.bytes} bytes, got ${info.size}`,
    );
  }
  const bytes = await readFile(filePath);
  const digest = sha256FileBytes(bytes);
  if (digest !== entry.sha256) {
    throw new ModelError(
      'MODEL_SHA256_MISMATCH',
      `${entry.id}: sha256 ${digest} != pinned ${entry.sha256} — refusing to load`,
    );
  }
}

/**
 * Resolver model cho pipeline workers:
 * - `pending` → từ chối ngay (không bao giờ load model chưa pin).
 * - `localDir` → file cục bộ + verify sha256/bytes (dev fixture, packaged bundle).
 * - `cdnBase`  → tải `${cdnBase}/${id}/${version}/${file}` vào cacheDir, verify
 *   sha256 + bytes trước khi dùng; cache hợp lệ → bỏ qua download (lazy, per doc 11).
 */
export class ModelResolver {
  readonly #options: Required<Pick<ModelResolverOptions, 'manifest' | 'cdnBase' | 'cacheDir'>>;
  readonly #localDir: string | null;
  readonly #fetch: typeof globalThis.fetch;
  readonly #ok = new Map<string, ResolvedModel>();

  constructor(options: ModelResolverOptions) {
    this.#options = {
      manifest: options.manifest,
      cdnBase: options.cdnBase ?? null,
      cacheDir: options.cacheDir ?? path.join(process.env.HOME ?? '/tmp', '.nesty', 'models'),
    };
    this.#localDir = options.localDir ?? null;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  entry(id: string): ModelEntry {
    const entry = this.#options.manifest.models.find((m) => m.id === id);
    if (!entry) {
      throw new ModelError('MODEL_NOT_IN_MANIFEST', `${id}: not present in the model manifest`);
    }
    return entry;
  }

  async ensure(id: string): Promise<ResolvedModel> {
    const cached = this.#ok.get(id);
    if (cached) return cached;
    const entry = this.entry(id);
    if (entry.status !== 'pinned') {
      throw new ModelError(
        'MODEL_NOT_PINNED',
        `${entry.id}: entry is ${entry.status} — the release CI must pin sha256 before use`,
      );
    }
    const resolved = this.#localDir
      ? await this.#ensureLocal(entry)
      : await this.#ensureCdn(entry);
    this.#ok.set(id, resolved);
    return resolved;
  }

  async #ensureLocal(entry: ModelEntry): Promise<ResolvedModel> {
    const filePath = path.join(this.#localDir as string, entry.file);
    if (!existsSync(filePath)) {
      throw new ModelError('MODEL_NOT_FOUND', `${entry.id}: ${filePath} does not exist`);
    }
    await verifyFile(filePath, entry);
    return { path: filePath, entry };
  }

  async #ensureCdn(entry: ModelEntry): Promise<ResolvedModel> {
    const cdnBase = this.#options.cdnBase;
    if (!cdnBase) {
      throw new ModelError('MODEL_SOURCE_UNSET', `${entry.id}: no localDir and no cdnBase configured`);
    }
    const dir = path.join(this.#options.cacheDir, entry.id, entry.version);
    const filePath = path.join(dir, entry.file);
    if (existsSync(filePath)) {
      try {
        await verifyFile(filePath, entry);
        return { path: filePath, entry };
      } catch {
        // cache hỏng /版本 khác — tải lại
      }
    }
    const url = `${cdnBase.replace(/\/$/, '')}/${entry.id}/${entry.version}/${entry.file}`;
    const response = await this.#fetch(url);
    if (!response.ok) {
      throw new ModelError('MODEL_DOWNLOAD_FAILED', `${entry.id}: HTTP ${response.status} from ${url}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== entry.bytes) {
      throw new ModelError(
        'MODEL_SIZE_MISMATCH',
        `${entry.id}: downloaded ${bytes.byteLength} bytes, manifest pins ${entry.bytes}`,
      );
    }
    if (sha256FileBytes(bytes) !== entry.sha256) {
      throw new ModelError(
        'MODEL_SHA256_MISMATCH',
        `${entry.id}: downloaded sha256 != pinned ${entry.sha256} — refusing to load`,
      );
    }
    await mkdir(dir, { recursive: true });
    await writeFile(filePath, bytes);
    return { path: filePath, entry };
  }
}
