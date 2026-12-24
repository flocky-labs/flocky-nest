/**
 * REST fallback client — chạy trọn vòng đời task qua HTTP của flocky-hub khi
 * không dùng được WSS (doc 10: /nest/register, /nest/connect, /nest/heartbeat,
 * /nest/tasks/available, /nest/tasks/{id}/bid, /nest/tasks/{id}/result).
 *
 * Khác với NestClient (push theo offer + assign), chế độ REST là POLL:
 * - heartbeat định kỳ giữ nest "Online"
 * - poll /nest/tasks/available → bid khớp capability → nhận TaskAssign ngay
 *   trong response (nếu thắng) → tải input qua presigned GET refs (#45,
 *   verify sha256) → execute → PUT output → POST result
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  manifestOf,
  type CapabilityProvider,
  type MaterializedInput,
  type ProviderResult,
} from './provider.js';
import type { HardwareManifest, InputFileRef } from '@nesty/protocol';
import { sha256Matches } from './sha256.js';
import { sha256Hex } from './sha256.js';
import type { FetchLike, LogEntry, LogLevel } from './nest-client.js';
import { errorMessage, sleep } from './util.js';

export interface NestCapabilityEntryLike {
  capability_id: string;
  contract_version: string;
  input_max_mb: number;
  formats: string[];
}

export interface ProvisionRequest {
  hubHttpUrl: string;
  /** API key `fk_…` có scope `nest:provision` (role nesty sau self-serve #39). */
  apiKey: string;
  name: string;
  hardware: HardwareManifest;
  providers: CapabilityProvider[];
  fetch?: FetchLike;
}

export interface ProvisionResult {
  nest_id: string;
  device_token: string;
}

function flattenCapabilities(providers: Iterable<CapabilityProvider>): NestCapabilityEntryLike[] {
  return manifestOf(providers).capabilities.map((cap) => ({
    capability_id: cap.capability_id,
    contract_version: cap.contract_version,
    input_max_mb: cap.accepts.input_max_mb,
    formats: cap.accepts.formats,
  }));
}

/**
 * POST /nest/register — đổi API key `fk_` (scope nest:provision) lấy device
 * token `fkn_…` cho nest này. Token giữ memory + persist qua safeStorage
 * (apps/desktop), KHÔNG log.
 */
export async function provisionNest(request: ProvisionRequest): Promise<ProvisionResult> {
  const doFetch = request.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const response = await doFetch(`${request.hubHttpUrl.replace(/\/$/, '')}/nest/register`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${request.apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: request.name,
      hardware_manifest: request.hardware,
      capabilities: flattenCapabilities(request.providers),
    }),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(`nest_register_failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  }
  const nestId = body['nest_id'];
  const deviceToken = body['device_token'];
  if (typeof nestId !== 'string' || typeof deviceToken !== 'string') {
    throw new Error('nest_register_failed: response missing nest_id/device_token');
  }
  return { nest_id: nestId, device_token: deviceToken };
}

/** TaskAssign trả về trong response của POST /nest/tasks/{id}/bid. */
export interface RestTaskAssign {
  task_id: string;
  output_file_id: string;
  output_upload_url: string;
  exec_deadline_ms: number;
  /** Presigned input GET refs — hub trả từ #45 (#44 GAP đã đóng). */
  inputs?: InputFileRef[];
}

export interface RestClientOptions {
  hubHttpUrl: string;
  /** Device token `fkn_…` — API key KHÔNG vào kênh job (fail-closed, test ac3 hub). */
  token: string;
  providers: CapabilityProvider[];
  /** Thư mục làm việc cho output tạm. */
  workDir: string;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  maxConcurrentTasks?: number;
  fetch?: FetchLike;
  random?: () => number;
  now?: () => number;
  logger?: (entry: LogEntry) => void;
}

export interface RestOffer {
  task_id: string;
  capability_id: string;
  title?: string;
  bid_deadline_ms?: number;
  /** Presigned input GET refs (từ #45) — bid response là nguồn chính xác. */
  inputs?: InputFileRef[];
}

/** Client REST fallback — vòng lặp heartbeat + poll/bid/execute/result. */
export class RestNestClient {
  readonly #options: RestClientOptions;
  readonly #fetch: FetchLike;
  readonly #providers = new Map<string, CapabilityProvider>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  #running = false;
  #inFlight = new Set<string>();

  constructor(options: RestClientOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    for (const provider of options.providers) {
      this.#providers.set(provider.capabilityId, provider);
    }
  }

  get isRunning(): boolean {
    return this.#running;
  }

  get activeCount(): number {
    return this.#inFlight.size;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    const pollMs = this.#options.pollIntervalMs ?? 1_000;
    const hbMs = this.#options.heartbeatIntervalMs ?? 20_000;
    void this.#heartbeat();
    this.#heartbeatTimer = setInterval(() => void this.#heartbeat(), hbMs);
    this.#timer = setInterval(() => void this.#pollOnce(), pollMs);
    void this.#pollOnce();
  }

  async stop(): Promise<void> {
    this.#running = false;
    if (this.#timer) clearInterval(this.#timer);
    if (this.#heartbeatTimer) clearInterval(this.#heartbeatTimer);
    this.#timer = null;
    this.#heartbeatTimer = null;
  }

  #log(level: LogLevel, event: string, message?: string, data?: Record<string, unknown>): void {
    this.#options.logger?.({
      at: this.#options.now?.() ?? Date.now(),
      level,
      event,
      message,
      data,
    });
  }

  async #call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const base = this.#options.hubHttpUrl.replace(/\/$/, '');
    const response = await this.#fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#options.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let json: unknown = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: response.status, json };
  }

  async #heartbeat(): Promise<void> {
    if (!this.#running) return;
    try {
      const { status } = await this.#call('POST', '/nest/heartbeat', {
        free_slots: Math.max(0, (this.#options.maxConcurrentTasks ?? 1) - this.#inFlight.size),
      });
      if (status >= 400) this.#log('warn', 'rest_heartbeat_failed', `HTTP ${status}`);
    } catch (error) {
      this.#log('warn', 'rest_heartbeat_failed', errorMessage(error));
    }
  }

  async #pollOnce(): Promise<void> {
    if (!this.#running) return;
    const free = (this.#options.maxConcurrentTasks ?? 1) - this.#inFlight.size;
    if (free <= 0) return;
    let offers: RestOffer[];
    try {
      const { status, json } = await this.#call('GET', '/nest/tasks/available');
      if (status >= 400) {
        this.#log('warn', 'rest_poll_failed', `HTTP ${status}`);
        return;
      }
      offers = ((json as { offers?: unknown })?.offers as RestOffer[] | undefined) ?? [];
    } catch (error) {
      this.#log('warn', 'rest_poll_failed', errorMessage(error));
      return;
    }
    for (const offer of offers) {
      if (!this.#running || this.#inFlight.size >= (this.#options.maxConcurrentTasks ?? 1)) break;
      if (this.#inFlight.has(offer.task_id)) continue;
      const provider = this.#providers.get(offer.capability_id);
      if (!provider) continue;
      void this.#bidAndRun(provider, offer).catch(() => undefined);
    }
  }

  async #bidAndRun(provider: CapabilityProvider, offer: RestOffer): Promise<void> {
    this.#inFlight.add(offer.task_id);
    try {
      const estimate = provider.estimate({ freeSlots: 1, offer: restOfferToPayload(offer) });
      const { status, json } = await this.#call('POST', `/nest/tasks/${offer.task_id}/bid`, {
        est_wait_ms: Math.max(0, Math.round(estimate.est_wait_ms)),
        est_exec_ms: Math.max(0, Math.round(estimate.est_exec_ms)),
        model_variant: estimate.model_variant ?? null,
        slot: 1,
      });
      if (status !== 200) {
        // thua cuộc / hết offer — bình thường, không warn ồn
        this.#log('debug', 'rest_bid_lost', `${offer.task_id}: HTTP ${status}`);
        return;
      }
      const assign = json as RestTaskAssign;
      this.#log('info', 'rest_assigned', `REST assign ${assign.task_id}`, {
        task_id: assign.task_id,
      });
      await this.#runTask(provider, assign, offer);
    } catch (error) {
      this.#log('warn', 'rest_task_failed', `${offer.task_id}: ${errorMessage(error)}`);
    } finally {
      this.#inFlight.delete(offer.task_id);
    }
  }

  async #runTask(provider: CapabilityProvider, assign: RestTaskAssign, offer: RestOffer): Promise<void> {
    await mkdir(this.#options.workDir, { recursive: true });
    // Mỗi task một thư mục riêng (như WSS record.dir) — xoá sạch sau settle/fail (#46).
    const taskDir = path.join(this.#options.workDir, assign.task_id.replace(/[^A-Za-z0-9._-]/g, '_'));
    try {
      await mkdir(taskDir, { recursive: true });
      const startedAt = this.#options.now?.() ?? Date.now();
      // exec_deadline_ms: hub gửi epoch ms (>1e12), doc 07 nói duration — như WSS (#44).
      const rawDeadline = assign.exec_deadline_ms;
      const nowMs = startedAt;
      const isEpoch = rawDeadline > 1e12;
      const deadlineAt = isEpoch ? rawDeadline : nowMs + rawDeadline;
      // #45: tải input qua presigned GET refs (ưu tiên assign.inputs, fallback
      // offer.inputs) + verify sha256 trước khi execute.
      const refs = assign.inputs ?? offer.inputs ?? [];
      const inputs = refs.length > 0 ? await this.#downloadInputs(taskDir, refs) : [];
      const result = await provider.execute({
        taskId: assign.task_id,
        capabilityId: provider.capabilityId,
        contractVersion: provider.contractVersion,
        params: {},
        inputs,
        workDir: taskDir,
        signal: new AbortController().signal,
        deadlineAt,
      });
      const data = result.output.data;
      if (!(data instanceof Uint8Array)) throw new Error('provider_output_invalid');
      const digest = sha256Hex(data);
      const selfCheck = result.selfCheck ?? { passed: true, details: `${data.byteLength} bytes` };
      if (!selfCheck.passed) throw new Error(`self_check_failed: ${selfCheck.details ?? ''}`);

      await this.#uploadWithRetry(assign.output_upload_url, result);
      const { status } = await this.#call('POST', `/nest/tasks/${assign.task_id}/result`, {
        output_file_id: assign.output_file_id,
        declared_sha256: digest,
        metrics: result.metrics ?? {},
        self_check: { pass: selfCheck.passed, ...(selfCheck.details ? { details: selfCheck.details } : {}) },
      });
      if (status >= 400) throw new Error(`rest_result_failed: HTTP ${status}`);
      this.#log('info', 'rest_result_ready', `submitted result ${assign.task_id}`, {
        task_id: assign.task_id,
        sha256: digest,
        input_count: inputs.length,
      });
    } finally {
      await this.#cleanupTaskDir(taskDir);
    }
  }

  /** Xoá thư mục tạm của task sau settle/fail (doc 07 §7). */
  async #cleanupTaskDir(taskDir: string): Promise<void> {
    try {
      await rm(taskDir, { recursive: true, force: true });
    } catch (error) {
      this.#log('warn', 'rest_cleanup_failed', `${taskDir}: ${errorMessage(error)}`);
    }
  }

  /** Tải input qua presigned GET + verify sha256 + ghi ra đĩa (doc 07 §7). */
  async #downloadInputs(taskDir: string, refs: InputFileRef[]): Promise<MaterializedInput[]> {
    const dir = path.join(taskDir, 'inputs');
    await mkdir(dir, { recursive: true });
    const materialized: MaterializedInput[] = [];
    for (const [index, ref] of refs.entries()) {
      const label = ref.name ?? ref.file_id ?? `input-${index}`;
      const response = await this.#fetch(ref.url, {});
      if (!response.ok) {
        throw new Error(`download_failed: HTTP ${response.status} (${label})`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!sha256Matches(bytes, ref.sha256)) {
        throw new Error(`INPUT_CORRUPT: sha256 mismatch (${label})`);
      }
      if (ref.bytes > 0 && bytes.byteLength !== ref.bytes) {
        throw new Error(`INPUT_CORRUPT: byte count mismatch (${label})`);
      }
      const safeName = path.basename(label).replace(/[^A-Za-z0-9._-]/g, '_') || 'input';
      const filePath = path.join(dir, `${index}-${safeName}`);
      await writeFile(filePath, bytes);
      materialized.push({
        name: label,
        path: filePath,
        bytes: bytes.byteLength,
        sha256: ref.sha256.toLowerCase(),
      });
    }
    return materialized;
  }

  async #uploadWithRetry(
    url: string,
    result: { output: { data: Uint8Array; contentType?: string } },
    attempts = 3,
  ): Promise<void> {
    let lastError: unknown = new Error('upload_failed');
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await this.#fetch(url, {
          method: 'PUT',
          headers: { 'content-type': result.output.contentType ?? 'application/octet-stream' },
          body: result.output.data as unknown as BodyInit,
        });
        if (response.ok) return;
        lastError = new Error(`upload_failed: HTTP ${response.status}`);
        const clientError =
          response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
        if (clientError) break;
      } catch (error) {
        lastError = error;
      }
      if (attempt < attempts) await sleep(250 * 2 ** (attempt - 1));
    }
    throw lastError;
  }
}

/** Đưa offer REST về TaskOfferPayload tối thiểu cho provider.estimate. */
function restOfferToPayload(offer: RestOffer): import('@nesty/protocol').TaskOfferPayload {
  return {
    task_id: offer.task_id,
    capability_id: offer.capability_id,
    title: offer.title ?? '',
    params: {},
    inputs: [],
    bid_deadline_ms: offer.bid_deadline_ms ?? 0,
  };
}
