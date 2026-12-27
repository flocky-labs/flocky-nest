import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  NEST_PROTOCOL_VERSION,
  ProtocolError,
  TaskStateMachine,
  createEnvelope,
  decodeHubToNest,
  decodeHubToNestFlat,
  encodeNestToHub,
  encodeNestToHubFlat,
  type CapabilityCatalogEntry,
  type CapabilityDeclaration,
  type HardwareManifest,
  type HubToNestMessage,
  type NestToHubMessage,
  type SettleOutcome,
  type TaskAssignPayload,
  type TaskOfferPayload,
  type TaskPhase,
  type TaskSyncPayload,
  type TaskTrigger,
} from '@nesty/protocol';
import { backoffDelay, type BackoffOptions } from './backoff.js';
import { Emitter } from './emitter.js';
import {
  acceptsOffer,
  manifestOf,
  type CapabilityProvider,
  type MaterializedInput,
} from './provider.js';
import { sha256Hex, sha256Matches } from './sha256.js';
import { defaultSocketFactory, type SocketFactory, type SocketLike } from './transport.js';
import { errorMessage, sleep, socketDataToText } from './util.js';

export type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'handshaking'
  | 'online'
  | 'reconnecting'
  | 'stopped';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  at: number;
  level: LogLevel;
  event: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface TaskSnapshot {
  taskId: string;
  phase: TaskPhase;
  title?: string;
  capabilityId?: string;
  outcome?: SettleOutcome;
  error?: string;
  /** Reward thật hub gửi kèm task_settled (#46/j201) —CreditsCard (#47). */
  rewardCredits?: number;
  updatedAt: number;
}

export interface ClientSnapshot {
  hubUrl: string;
  name: string;
  state: ConnectionState;
  sessionId: string | null;
  maxConcurrentTasks: number;
  activeSlots: number;
  capabilities: CapabilityDeclaration[];
  activeTasks: TaskSnapshot[];
  recentTasks: TaskSnapshot[];
  lastPongAt: number | null;
}

export interface NestClientEvents {
  state: [ConnectionState];
  log: [LogEntry];
  task: [TaskSnapshot];
  capabilities: [CapabilityDeclaration[]];
  hub_error: [{ code: string; message: string }];
}

export interface NestClientOptions {
  /** WSS endpoint của hub, vd `wss://hub.flock.example/nest/ws`. */
  hubUrl: string;
  /** Nest Token `fkn_…` (doc 07 §2). */
  token: string;
  /** Tên Nest hiển thị trên dashboard. */
  name: string;
  hardware: HardwareManifest;
  providers: CapabilityProvider[];
  /** Thư mục làm việc cho input tạm — xoá sạch sau mỗi task. */
  workDir: string;
  maxConcurrentTasks?: number;
  /**
   * Wire format: 'envelope' (doc 07 v2 — mock hub/test) hoặc 'hub-flat'
   * (wire thật của flocky-hub @ b2e93b6 — #44 D1). Mặc định 'envelope'.
   */
  wireFormat?: WireFormat;
  /** Heartbeat 20s/lần (doc 07 §4). */
  pingIntervalMs?: number;
  /** Quá 60s không có pong → coi như mất kết nối, đóng để reconnect. */
  offlineAfterMs?: number;
  welcomeTimeoutMs?: number;
  /** TTL an toàn cho một bid đã gửi mà hub chưa assign/settled. */
  pendingBidTtlMs?: number;
  uploadAttempts?: number;
  retryBaseDelayMs?: number;
  backoff?: BackoffOptions;
  createSocket?: SocketFactory;
  fetch?: FetchLike;
  random?: () => number;
  now?: () => number;
  logger?: (entry: LogEntry) => void;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type WireFormat = 'envelope' | 'hub-flat';

interface TaskRecord {
  taskId: string;
  sm: TaskStateMachine;
  phase: TaskPhase;
  title: string;
  capabilityId: string;
  provider: CapabilityProvider;
  slot: number;
  modelVariant: string | null;
  offer: TaskOfferPayload;
  dir: string;
  updatedAt: number;
  finalized: boolean;
  outcome?: SettleOutcome;
  rewardCredits?: number;
  error?: string;
  controller: AbortController;
  bidExpiry?: ReturnType<typeof setTimeout>;
  deadlineTimer?: ReturnType<typeof setTimeout>;
  /** Promise dọn thư mục + nhả slot — lưu lại để `stop()` chờ dọn xong. */
  cleanup?: Promise<void>;
}

const RECENT_TASKS_LIMIT = 50;

/**
 * NestClient — daemon logic phía Nest (doc 07):
 * - kết nối WSS outbound, `hello` → `welcome` → ONLINE
 * - heartbeat `ping` 20s, mất tín hiệu ≥ 60s → reconnect backoff 1s→60s + jitter
 * - `task_offer` → `bid` (metadata, trong bid_deadline_ms) → `task_assign` → tải input
 *   (verify sha256) → execute provider → PUT output → `result_ready` → `task_settled`
 * - xoá input sau khi task settled/aborted (doc 07 §7)
 */
export class NestClient {
  readonly #events = new Emitter<NestClientEvents>();
  readonly #options: NestClientOptions;
  readonly #fetch: FetchLike;
  readonly #createSocket: SocketFactory;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #pingIntervalMs: number;
  readonly #offlineAfterMs: number;
  readonly #welcomeTimeoutMs: number;
  readonly #pendingBidTtlMs: number;
  readonly #uploadAttempts: number;
  readonly #retryBaseDelayMs: number;
  readonly #backoff: BackoffOptions;
  readonly #maxConcurrentTasks: number;
  readonly #wireFormat: WireFormat;

  #providers = new Map<string, CapabilityProvider>();
  #state: ConnectionState = 'idle';
  #socket: SocketLike | null = null;
  #handshaken = false;
  #stopped = false;
  #sessionId: string | null = null;
  #lastPongAt: number | null = null;
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  #activeJobs = new Map<string, TaskRecord>();
  #recentTasks: TaskSnapshot[] = [];
  #lastManifestSent = '';

  constructor(options: NestClientOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#createSocket = options.createSocket ?? defaultSocketFactory;
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? Date.now;
    this.#pingIntervalMs = options.pingIntervalMs ?? 20_000;
    this.#offlineAfterMs = options.offlineAfterMs ?? 60_000;
    this.#welcomeTimeoutMs = options.welcomeTimeoutMs ?? 10_000;
    this.#pendingBidTtlMs = options.pendingBidTtlMs ?? 60_000;
    this.#uploadAttempts = Math.max(1, options.uploadAttempts ?? 3);
    this.#retryBaseDelayMs = options.retryBaseDelayMs ?? 250;
    this.#backoff = options.backoff ?? {};
    this.#maxConcurrentTasks = Math.max(
      1,
      options.maxConcurrentTasks ?? options.hardware.max_concurrent_tasks ?? 1,
    );
    this.#wireFormat = options.wireFormat ?? 'envelope';
    for (const provider of options.providers) {
      this.#providers.set(provider.capabilityId, provider);
    }
  }

  get state(): ConnectionState {
    return this.#state;
  }

  get sessionId(): string | null {
    return this.#sessionId;
  }

  on<K extends keyof NestClientEvents>(
    event: K,
    listener: (...args: NestClientEvents[K]) => void,
  ): () => void {
    return this.#events.on(event, listener);
  }

  snapshot(): ClientSnapshot {
    return {
      hubUrl: this.#options.hubUrl,
      name: this.#options.name,
      state: this.#state,
      sessionId: this.#sessionId,
      maxConcurrentTasks: this.#maxConcurrentTasks,
      activeSlots: this.#activeJobs.size,
      capabilities: manifestOf(this.#providers.values()).capabilities,
      activeTasks: [...this.#activeJobs.values()].map((record) => this.#snapshotOf(record)),
      recentTasks: [...this.#recentTasks],
      lastPongAt: this.#lastPongAt,
    };
  }

  /** Bắt đầu vòng lặp kết nối (không chặn tới khi ONLINE — theo dõi event `state`). */
  start(): void {
    if (this.#state !== 'idle' && this.#state !== 'stopped') return;
    this.#stopped = false;
    this.#reconnectAttempt = 0;
    this.#connect();
  }

  /** Ngắt đúng quy trình: gửi `bye`, đóng socket, huỷ task đang chạy và dọn input. */
  async stop(): Promise<void> {
    if (this.#state === 'stopped') return;
    this.#stopped = true;
    this.#clearReconnectTimer();
    this.#clearWelcomeTimer();
    this.#clearPingTimer();
    if (this.#socket && this.#handshaken) {
      this.#send('bye', {});
    }
    const socket = this.#socket;
    this.#socket = null;
    this.#handshaken = false;
    try {
      socket?.close(1000, 'shutdown');
    } catch {
      // socket đã đóng
    }
    await Promise.all(
      [...this.#activeJobs.values()].map((record) =>
        this.#finalize(record, 'aborted', 'client_stopped'),
      ),
    );
    this.#setState('stopped');
  }

  /** Bật/tắt capability khi đang online → gửi `capability_update` (doc 07 §3). */
  updateProviders(providers: CapabilityProvider[]): void {
    this.#providers = new Map(providers.map((provider) => [provider.capabilityId, provider]));
    const manifest = manifestOf(this.#providers.values());
    const serialized = JSON.stringify(manifest);
    this.#events.emit('capabilities', manifest.capabilities);
    if (this.#state === 'online' && serialized !== this.#lastManifestSent) {
      if (this.#send('capability_update', { capability_manifest: manifest })) {
        this.#lastManifestSent = serialized;
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Kết nối                                                                 */
  /* ---------------------------------------------------------------------- */

  #connect(): void {
    if (this.#stopped) return;
    this.#setState(this.#reconnectAttempt > 0 ? 'reconnecting' : 'connecting');
    let socket: SocketLike;
    try {
      socket = this.#createSocket(this.#options.hubUrl);
    } catch (error) {
      this.#log('error', 'socket_create_failed', errorMessage(error));
      this.#scheduleReconnect();
      return;
    }
    this.#socket = socket;
    this.#handshaken = false;

    socket.onopen = () => {
      if (this.#socket !== socket) return;
      this.#setState('handshaking');
      const manifest = manifestOf(this.#providers.values());
      this.#lastManifestSent = JSON.stringify(manifest);
      this.#send('hello', {
        token: this.#options.token,
        protocol_version: NEST_PROTOCOL_VERSION,
        capability_manifest: manifest,
        hardware_manifest: {
          ...this.#options.hardware,
          nest_name: this.#options.hardware.nest_name || this.#options.name,
          max_concurrent_tasks: this.#maxConcurrentTasks,
        },
      });
      this.#welcomeTimer = setTimeout(() => {
        if (this.#socket === socket && !this.#handshaken) {
          this.#log('warn', 'welcome_timeout', `no welcome within ${this.#welcomeTimeoutMs}ms`);
          this.#closeSocket(socket, 4000, 'welcome_timeout');
        }
      }, this.#welcomeTimeoutMs);
    };

    socket.onmessage = (event) => {
      if (this.#socket !== socket) return;
      void this.#onRawMessage(event.data);
    };

    socket.onclose = (event) => {
      if (this.#socket !== socket) return;
      this.#onSocketClosed(socket, event?.code, event?.reason);
    };

    socket.onerror = () => {
      this.#log('warn', 'socket_error', `failed to connect to ${this.#options.hubUrl}`);
    };
  }

  #onSocketClosed(socket: SocketLike, code?: number, reason?: string): void {
    if (this.#socket !== socket) return;
    this.#socket = null;
    this.#handshaken = false;
    this.#sessionId = null;
    this.#clearWelcomeTimer();
    this.#clearPingTimer();
    if (this.#stopped) return;
    this.#log('warn', 'disconnected', 'lost connection to hub', { code, reason });
    this.#scheduleReconnect();
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#reconnectTimer) return;
    const attempt = this.#reconnectAttempt;
    const delayMs = backoffDelay(attempt, this.#backoff, this.#random);
    this.#reconnectAttempt = attempt + 1;
    this.#setState('reconnecting');
    this.#log('info', 'reconnect_scheduled', `retrying in ${delayMs}ms`, { attempt, delayMs });
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connect();
    }, delayMs);
  }

  #closeSocket(socket: SocketLike, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // bỏ qua — onclose sẽ dọn trạng thái
    }
    if (this.#socket === socket) {
      this.#onSocketClosed(socket, code, reason);
    }
  }

  #startPingTimer(): void {
    this.#clearPingTimer();
    this.#pingTimer = setInterval(() => {
      if (this.#state !== 'online') return;
      const now = this.#now();
      if (this.#lastPongAt !== null && now - this.#lastPongAt >= this.#offlineAfterMs) {
        this.#log('warn', 'heartbeat_timeout', `no pong for ${this.#offlineAfterMs}ms`);
        const socket = this.#socket;
        if (socket) this.#closeSocket(socket, 4001, 'heartbeat_timeout');
        return;
      }
      this.#send('ping', {
        free_slots: Math.max(0, this.#maxConcurrentTasks - this.#activeJobs.size),
      });
    }, this.#pingIntervalMs);
  }

  #send<TType extends NestToHubMessage['type']>(
    type: TType,
    payload: Extract<NestToHubMessage, { type: TType }>['payload'],
  ): boolean {
    const socket = this.#socket;
    if (!socket) return false;
    try {
      const message = createEnvelope(type, payload) as NestToHubMessage;
      socket.send(
        this.#wireFormat === 'hub-flat' ? encodeNestToHubFlat(message) : encodeNestToHub(message),
      );
      return true;
    } catch (error) {
      if (error instanceof ProtocolError) {
        this.#log('error', 'encode_failed', error.message, { code: error.code, type });
      } else {
        this.#log('warn', 'send_failed', errorMessage(error), { type });
      }
      return false;
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Nhận message từ hub                                                     */
  /* ---------------------------------------------------------------------- */

  async #onRawMessage(data: unknown): Promise<void> {
    const text = await socketDataToText(data);
    let message: HubToNestMessage;
    try {
      message =
        this.#wireFormat === 'hub-flat' ? decodeHubToNestFlat(text) : decodeHubToNest(text);
    } catch (error) {
      const code = error instanceof ProtocolError ? error.code : 'INVALID_MESSAGE';
      this.#log('warn', 'message_rejected', errorMessage(error), { code });
      return;
    }

    switch (message.type) {
      case 'welcome': {
        this.#clearWelcomeTimer();
        if (this.#handshaken) break;
        this.#handshaken = true;
        this.#sessionId = message.payload.session_id;
        this.#reconnectAttempt = 0;
        this.#lastPongAt = this.#now();
        this.#setState('online');
        this.#log('info', 'connected', `connected to hub — session ${message.payload.session_id}`, {
          session_id: message.payload.session_id,
        });
        this.#startPingTimer();
        if (message.payload.capability_sync) {
          this.#reconcileCapabilities(message.payload.capability_sync.catalog);
        }
        break;
      }
      case 'pong': {
        this.#lastPongAt = this.#now();
        break;
      }
      case 'task_offer': {
        void this.#onOffer(message.payload);
        break;
      }
      case 'task_assign': {
        this.#onAssign(message.payload);
        break;
      }
      case 'task_cancel': {
        this.#onCancel(message.payload.task_id, message.payload.reason);
        break;
      }
      case 'task_settled': {
        // N1 (#53): forward cả reward_credits — trước đây rớt ở đây nên
        // CreditsCard không bao giờ > 0 dù protocol đã parse (hub-flat:177).
        this.#onSettled(message.payload.task_id, message.payload.outcome, message.payload.reward_credits);
        break;
      }
      case 'task_sync': {
        this.#onTaskSync(message.payload);
        break;
      }
      case 'capability_sync': {
        this.#reconcileCapabilities(message.payload.catalog);
        break;
      }
      case 'error': {
        this.#log('error', 'hub_error', `${message.payload.code}: ${message.payload.message}`, {
          code: message.payload.code,
        });
        this.#events.emit('hub_error', message.payload);
        if (this.#state === 'handshaking' && this.#socket) {
          this.#closeSocket(this.#socket, 4002, 'hub_error');
        }
        break;
      }
    }
  }

  #reconcileCapabilities(catalog: CapabilityCatalogEntry[]): void {
    const byId = new Map(catalog.map((entry) => [entry.capability_id, entry]));
    const kept: CapabilityProvider[] = [];
    for (const provider of this.#providers.values()) {
      const entry = byId.get(provider.capabilityId);
      // Hub không gửi contract_version trong CatalogEntry (#44 D15) → giữ provider,
      // schema do params_schema/input_max_mb bảo đảm. Có version thì phải khớp.
      if (entry && (entry.contract_version === undefined || entry.contract_version === provider.contractVersion)) {
        kept.push(provider);
      } else {
        this.#log('info', 'capability_dropped', `dropped ${provider.capabilityId} per capability_sync`, {
          capability_id: provider.capabilityId,
        });
      }
    }
    this.#log('info', 'capability_synced', `${kept.length}/${this.#providers.size} capabilities kept`);
    this.updateProviders(kept);
  }

  /* ---------------------------------------------------------------------- */
  /* Vòng đời task                                                           */
  /* ---------------------------------------------------------------------- */

  async #onOffer(offer: TaskOfferPayload): Promise<void> {
    if (this.#state !== 'online') return;
    if (this.#activeJobs.has(offer.task_id)) {
      this.#log('debug', 'offer_duplicate', `skipped duplicate offer ${offer.task_id}`);
      return;
    }
    const freeSlots = this.#maxConcurrentTasks - this.#activeJobs.size;
    if (freeSlots <= 0) {
      this.#log('info', 'offer_skipped', 'no free slots', {
        task_id: offer.task_id,
        reason: 'no_free_slot',
      });
      return;
    }
    const provider = this.#providers.get(offer.capability_id);
    if (!provider) {
      this.#log('info', 'offer_skipped', `capability not exposed: ${offer.capability_id}`, {
        task_id: offer.task_id,
        reason: 'capability_not_offered',
      });
      return;
    }
    const acceptance = acceptsOffer(provider, offer);
    if (!acceptance.ok) {
      this.#log('info', 'offer_skipped', `offer out of scope: ${acceptance.reason}`, {
        task_id: offer.task_id,
        reason: acceptance.reason,
      });
      return;
    }

    let estimate;
    try {
      estimate = provider.estimate({ offer, freeSlots });
    } catch (error) {
      this.#log('warn', 'estimate_failed', errorMessage(error), { task_id: offer.task_id });
      return;
    }

    // Ràng buộc riêng của provider sau khi có estimate (vd exec budget):
    // REJECT ngay lúc nhận — không bid, không tạo task record, không rơi vào
    // kịch bản nhận rồi cancel-refund giữa chừng (finding 2, 27/12).
    if (provider.rejectsOffer) {
      const rejectReason = provider.rejectsOffer({ offer, estimate });
      if (rejectReason) {
        this.#log('info', 'offer_skipped', rejectReason, {
          task_id: offer.task_id,
          reason: rejectReason,
          est_exec_ms: estimate.est_exec_ms,
        });
        return;
      }
    }

    const usedSlots = new Set([...this.#activeJobs.values()].map((record) => record.slot));
    let slot = 1;
    while (usedSlots.has(slot) && slot <= this.#maxConcurrentTasks) slot += 1;

    const record: TaskRecord = {
      taskId: offer.task_id,
      sm: new TaskStateMachine(),
      phase: 'idle',
      title: offer.title,
      capabilityId: offer.capability_id,
      provider,
      slot,
      modelVariant: estimate.model_variant ?? null,
      offer,
      dir: this.#taskDir(offer.task_id),
      updatedAt: this.#now(),
      finalized: false,
      controller: new AbortController(),
    };
    this.#activeJobs.set(record.taskId, record);
    this.#transition(record, 'offer');

    const sent = this.#send('bid', {
      task_id: offer.task_id,
      est_wait_ms: Math.max(0, Math.round(estimate.est_wait_ms)),
      est_exec_ms: Math.max(0, Math.round(estimate.est_exec_ms)),
      model_variant: record.modelVariant,
      slot,
    });
    if (!sent) {
      this.#finalize(record, 'aborted', 'bid_send_failed');
      return;
    }
    this.#transition(record, 'bid');
    this.#log('info', 'bid_sent', `bid ${offer.task_id} (${offer.capability_id})`, {
      task_id: offer.task_id,
      capability_id: offer.capability_id,
      slot,
      est_exec_ms: estimate.est_exec_ms,
    });

    record.bidExpiry = setTimeout(() => {
      if (!record.finalized && record.sm.phase === 'bidding') {
        this.#log('warn', 'bid_expired', `hub never answered bid ${record.taskId}`, {
          task_id: record.taskId,
        });
        this.#finalize(record, 'aborted', 'bid_ttl_expired');
      }
    }, this.#pendingBidTtlMs);
  }

  #onAssign(payload: TaskAssignPayload): void {
    const record = this.#activeJobs.get(payload.task_id);
    if (!record) {
      this.#log('info', 'assign_ignored', `assign for a task no longer held: ${payload.task_id}`, {
        task_id: payload.task_id,
      });
      return;
    }
    if (!record.sm.can('assign')) {
      this.#log('warn', 'assign_ignored', `task ${payload.task_id} is in ${record.sm.phase}`, {
        task_id: payload.task_id,
        phase: record.sm.phase,
      });
      return;
    }
    if (record.bidExpiry) clearTimeout(record.bidExpiry);
    this.#transition(record, 'assign');
    this.#log('info', 'task_assigned', `assigned ${payload.task_id}`, {
      task_id: payload.task_id,
      exec_deadline_ms: payload.exec_deadline_ms,
    });
    void this.#runTask(record, payload);
  }

  async #runTask(record: TaskRecord, assign: TaskAssignPayload): Promise<void> {
    // exec_deadline_ms: doc 07 v2 nói duration, nhưng flocky-hub gửi epoch ms
    // (task.timeout_at_ms, #44 phát hiện ở E2E). Phân biệt theo độ lớn: giá trị
    // > 1e12 là epoch tuyệt đối, ngược lại là duration tính từ bây giờ.
    const rawDeadline = assign.exec_deadline_ms;
    const nowMs = this.#now();
    const isEpoch = rawDeadline > 1e12;
    const deadlineAt = isEpoch ? rawDeadline : nowMs + rawDeadline;
    const delayMs = Math.min(Math.max(0, deadlineAt - nowMs), 2 ** 31 - 1);
    record.deadlineTimer = setTimeout(() => {
      if (!record.finalized) {
        this.#log('warn', 'exec_deadline_exceeded', `exec_deadline exceeded for ${record.taskId}`, {
          task_id: record.taskId,
        });
        record.controller.abort(new DOMException('exec_deadline_exceeded', 'AbortError'));
      }
    }, delayMs);

    try {
      const inputs = await this.#downloadInputs(record);
      if (record.finalized) return;
      this.#transition(record, 'download_complete');

      const startedAt = this.#now();
      const result = await record.provider.execute({
        taskId: record.taskId,
        capabilityId: record.capabilityId,
        contractVersion: record.offer.contract_version ?? record.provider.contractVersion,
        params: record.offer.params,
        inputs,
        workDir: record.dir,
        signal: record.controller.signal,
        deadlineAt: deadlineAt,
      });
      if (record.finalized) return;
      if (record.controller.signal.aborted) throw new Error('exec_deadline_exceeded');
      this.#transition(record, 'execute_complete');

      const data = result.output.data;
      if (!(data instanceof Uint8Array)) throw new Error('provider_output_invalid');
      const digest = sha256Hex(data);
      const selfCheck = result.selfCheck ?? {
        passed: true,
        details: `${data.byteLength} bytes, sha256 ${digest}`,
      };
      if (!selfCheck.passed) throw new Error(`self_check_failed: ${selfCheck.details ?? ''}`);

      // PUT output lên presigned URL nhận từ assign (D11); hub tự hash verify
      // declared_sha256 — nest không tự khai url (D5, cập nhật doc 07 v2 #43).
      await this.#uploadWithRetry(assign.output_upload_url, result, record.controller.signal);
      if (record.finalized) return;

      const execMs = Math.max(0, Math.round(this.#now() - startedAt));
      const sent = this.#send('result_ready', {
        task_id: record.taskId,
        output_file_id: assign.output_file_id,
        declared_sha256: digest,
        metrics: {
          ...result.metrics,
          exec_ms: execMs,
          model_used: record.modelVariant,
        },
        self_check: selfCheck,
      });
      if (!sent) throw new Error('send_result_ready_failed');
      this.#transition(record, 'upload_complete');
      this.#log('info', 'result_ready', `submitted result ${record.taskId}`, {
        task_id: record.taskId,
        bytes: data.byteLength,
        sha256: digest,
      });
    } catch (error) {
      if (record.finalized) return;
      const message = errorMessage(error);
      this.#log('warn', 'task_aborted', `task ${record.taskId} failed: ${message}`, {
        task_id: record.taskId,
      });
      this.#finalize(record, 'aborted', message);
    } finally {
      if (record.deadlineTimer) clearTimeout(record.deadlineTimer);
    }
  }

  async #downloadInputs(record: TaskRecord): Promise<MaterializedInput[]> {
    const dir = path.join(record.dir, 'inputs');
    await mkdir(dir, { recursive: true });
    const signal = record.controller.signal;
    const materialized: MaterializedInput[] = [];
    for (const [index, ref] of record.offer.inputs.entries()) {
      // Hub gửi file_id thay vì name (#44 D10) — dùng tên hiển thị tốt nhất có.
      const label = ref.name ?? ref.file_id ?? `input-${index}`;
      const response = await this.#fetch(ref.url, { signal });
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
    result: { output: { data: Uint8Array; contentType?: string }; metrics?: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.#uploadAttempts; attempt += 1) {
      let retryable = true;
      try {
        const response = await this.#fetch(url, {
          method: 'PUT',
          headers: { 'content-type': result.output.contentType ?? 'application/octet-stream' },
          body: result.output.data as unknown as BodyInit,
          signal,
        });
        if (response.ok) return;
        lastError = new Error(`upload_failed: HTTP ${response.status}`);
        const clientError =
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408 &&
          response.status !== 429;
        if (clientError) retryable = false;
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
      }
      if (!retryable) break;
      if (attempt < this.#uploadAttempts) {
        await sleep(this.#retryBaseDelayMs * 2 ** (attempt - 1), signal);
      }
    }
    throw lastError instanceof Error ? lastError : new Error('upload_failed');
  }

  #onCancel(taskId: string, reason: string): void {
    const record = this.#activeJobs.get(taskId);
    if (!record) {
      this.#log('debug', 'cancel_unknown', `task_cancel for an inactive task: ${taskId}`, {
        task_id: taskId,
      });
      return;
    }
    this.#log('info', 'task_cancelled', `hub cancelled ${taskId}: ${reason}`, { task_id: taskId, reason });
    this.#finalize(record, 'aborted', `cancelled: ${reason}`);
  }

  #onSettled(taskId: string, outcome: SettleOutcome, rewardCredits?: number): void {
    const record = this.#activeJobs.get(taskId);
    if (!record) {
      this.#log('info', 'settled_unknown', `task_settled for an inactive task: ${taskId}`, {
        task_id: taskId,
        outcome,
      });
      return;
    }
    if (!record.sm.can('settled')) {
      this.#log('warn', 'settled_ignored', `task ${taskId} in ${record.sm.phase} does not accept settled`, {
        task_id: taskId,
      });
      return;
    }
    record.outcome = outcome;
    if (typeof rewardCredits === 'number') record.rewardCredits = rewardCredits;
    this.#transition(record, 'settled');
    this.#log('info', 'task_settled', `${taskId}: ${outcome}`, {
      task_id: taskId,
      outcome,
      ...(typeof rewardCredits === 'number' ? { reward_credits: rewardCredits } : {}),
    });
    this.#finalize(record, 'settled');
  }

  #onTaskSync(payload: TaskSyncPayload): void {
    const statusById = new Map(payload.tasks.map((entry) => [entry.task_id, entry.status]));
    for (const record of [...this.#activeJobs.values()]) {
      const status = statusById.get(record.taskId);
      if (status !== 'active') {
        this.#log('info', 'task_sync_abort', `task_sync: dropping ${record.taskId} (${status ?? 'not in sync'})`, {
          task_id: record.taskId,
          status: status ?? 'not_listed',
        });
        this.#finalize(record, 'aborted', `task_sync: ${status ?? 'not_listed'}`);
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Helpers                                                                 */
  /* ---------------------------------------------------------------------- */

  #transition(record: TaskRecord, trigger: TaskTrigger): void {
    const phase = record.sm.send(trigger);
    record.phase = phase;
    record.updatedAt = this.#now();
    this.#events.emit('task', this.#snapshotOf(record));
  }

  /**
   * Đưa task về trạng thái kết thúc, xoá input/output tạm rồi trả slot về IDLE.
   * Idempotent: gọi lại khi đã finalize sẽ trả về đúng promise dọn dẹp đang chạy.
   */
  #finalize(record: TaskRecord, phase: 'settled' | 'aborted', error?: string): Promise<void> {
    if (record.finalized) return record.cleanup ?? Promise.resolve();
    record.finalized = true;
    if (record.bidExpiry) clearTimeout(record.bidExpiry);
    if (record.deadlineTimer) clearTimeout(record.deadlineTimer);
    if (phase === 'aborted' && record.sm.can('cancel')) {
      record.error = error;
      record.phase = record.sm.send('cancel');
    } else if (phase === 'aborted' && record.sm.can('abort')) {
      record.error = error;
      record.phase = record.sm.send('abort');
    } else if (phase === 'aborted' && record.error === undefined && error !== undefined) {
      record.error = error;
    }
    record.updatedAt = this.#now();
    record.controller.abort();
    const snapshot = this.#snapshotOf(record);
    this.#events.emit('task', snapshot);
    record.cleanup = rm(record.dir, { recursive: true, force: true })
      .catch(() => undefined)
      .then(() => {
        if (record.sm.phase === 'settled' || record.sm.phase === 'aborted') {
          record.sm.send('release');
        }
        this.#recentTasks.unshift(snapshot);
        if (this.#recentTasks.length > RECENT_TASKS_LIMIT) {
          this.#recentTasks.length = RECENT_TASKS_LIMIT;
        }
        if (this.#activeJobs.get(record.taskId) === record) {
          this.#activeJobs.delete(record.taskId);
        }
      });
    return record.cleanup;
  }

  #snapshotOf(record: TaskRecord): TaskSnapshot {
    return {
      taskId: record.taskId,
      phase: record.phase,
      title: record.title,
      capabilityId: record.capabilityId,
      outcome: record.outcome,
      rewardCredits: record.rewardCredits,
      error: record.error,
      updatedAt: record.updatedAt,
    };
  }

  #taskDir(taskId: string): string {
    const safe = taskId.replace(/[^A-Za-z0-9._-]/g, '_');
    return path.join(this.#options.workDir, safe);
  }

  #setState(state: ConnectionState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#events.emit('state', state);
  }

  #log(level: LogLevel, event: string, message?: string, data?: Record<string, unknown>): void {
    const entry: LogEntry = { at: this.#now(), level, event, message, data };
    this.#events.emit('log', entry);
    this.#options.logger?.(entry);
  }

  #clearReconnectTimer(): void {
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
  }

  #clearWelcomeTimer(): void {
    if (this.#welcomeTimer) {
      clearTimeout(this.#welcomeTimer);
      this.#welcomeTimer = null;
    }
  }

  #clearPingTimer(): void {
    if (this.#pingTimer) {
      clearInterval(this.#pingTimer);
      this.#pingTimer = null;
    }
  }
}
