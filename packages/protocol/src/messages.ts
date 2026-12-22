import type { Envelope } from './envelope.js';

/* -------------------------------------------------------------------------- */
/* Manifests — doc 07 §2 (hardware) & §3 (capability)                          */
/* -------------------------------------------------------------------------- */

export interface HardwareManifest {
  nest_name: string;
  os: string;
  cpu: { model: string; cores: number };
  gpu: { present: boolean; model?: string | null; vram_gb?: number | null };
  ram_gb: number;
  network?: { bandwidth_mbps?: number };
  max_concurrent_tasks: number;
  availability?: { always: boolean; windows?: string[] };
}

export interface CapabilityTool {
  name: string;
  version: string;
  models?: string[];
}

export interface CapabilityAccepts {
  input_max_mb: number;
  formats: string[];
}

export interface CapabilityDeclaration {
  capability_id: string;
  contract_version: string;
  tools: CapabilityTool[];
  accepts: CapabilityAccepts;
}

export interface CapabilityManifest {
  capabilities: CapabilityDeclaration[];
}

/**
 * Mục trong catalog gateway gửi kèm `welcome` / `capability_sync`.
 * `contract_version` tuỳ chọn: flocky-hub hiện KHÔNG gửi trường này trong
 * CatalogEntry (#44 D15) — khi thiếu, nest giữ provider và tự kiểm bằng
 * contractVersion khai báo lúc hello.
 */
export interface CapabilityCatalogEntry {
  capability_id: string;
  contract_version?: string;
  params_schema?: Record<string, unknown>;
  input_max_mb?: number;
  formats?: string[];
}

export interface CapabilitySyncPayload {
  catalog: CapabilityCatalogEntry[];
}

/* -------------------------------------------------------------------------- */
/* nest → gw — doc 07 §5                                                       */
/* -------------------------------------------------------------------------- */

export interface HelloPayload {
  token: string;
  protocol_version: string;
  capability_manifest: CapabilityManifest;
  hardware_manifest: HardwareManifest;
}

export interface PingPayload {
  /** Số slot thực thi còn trống lúc gửi ping (doc 07 §4). */
  free_slots: number;
  /** Chỉ số tải tuỳ chọn — chỉ để quan sát, không dùng để định tuyến. */
  load?: { cpu_pct: number; gpu_pct: number | null };
}

export interface BidPayload {
  task_id: string;
  est_wait_ms: number;
  est_exec_ms: number;
  model_variant: string | null;
  slot: number;
}

export interface SelfCheck {
  passed: boolean;
  details?: string;
}

/**
 * Kết quả nộp về — KHÔNG có output url: nest PUT bytes lên presigned URL nhận
 * từ `task_assign.output_upload_url`, hub tự hash và verify `declared_sha256`
 * fail-closed (cập nhật doc 07 v2 #43; #44 D5).
 */
export interface ResultReadyPayload {
  task_id: string;
  output_file_id: string;
  declared_sha256: string;
  metrics: Record<string, unknown>;
  self_check: SelfCheck;
}

export interface CapabilityUpdatePayload {
  capability_manifest: CapabilityManifest;
}

export type ByePayload = Record<string, never>;

export type HelloMessage = Envelope<'hello', HelloPayload>;
export type PingMessage = Envelope<'ping', PingPayload>;
export type BidMessage = Envelope<'bid', BidPayload>;
export type ResultReadyMessage = Envelope<'result_ready', ResultReadyPayload>;
export type CapabilityUpdateMessage = Envelope<'capability_update', CapabilityUpdatePayload>;
export type ByeMessage = Envelope<'bye', ByePayload>;

export type NestToHubMessage =
  | HelloMessage
  | PingMessage
  | BidMessage
  | ResultReadyMessage
  | CapabilityUpdateMessage
  | ByeMessage;

export type NestToHubType = NestToHubMessage['type'];

/* -------------------------------------------------------------------------- */
/* gw → nest — doc 07 §5                                                       */
/* -------------------------------------------------------------------------- */

export interface WelcomePayload {
  session_id: string;
  contract_version?: string;
  capability_sync?: CapabilitySyncPayload;
  /** flocky-hub gửi kèm (epoch ms) — chỉ để quan sát (#44 D8). */
  server_time_ms?: number;
}

export interface PongPayload {
  server_time_ms?: number;
}

/**
 * File input đính kèm offer. flocky-hub gửi `file_id` (không có `name`),
 * doc 07 v2 định nghĩa `name` — nesty chấp nhận một trong hai (#44 D10).
 */
export interface InputFileRef {
  name?: string;
  file_id?: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface TaskOfferPayload {
  task_id: string;
  capability_id: string;
  /** flocky-hub hiện không gửi — nest tự kiểm bằng contractVersion của provider (#44 D10). */
  contract_version?: string;
  title: string;
  params: Record<string, unknown>;
  inputs: InputFileRef[];
  bid_deadline_ms: number;
  est_output_mb?: number;
}

export interface TaskAssignPayload {
  task_id: string;
  /** File record đã cấp sẵn cho output — nhả lại trong `result_ready` (#44 D11, cập nhật doc 07 v2 #43). */
  output_file_id: string;
  /** Presigned PUT cho output — nest tự tính sha256, hub verify fail-closed. */
  output_upload_url: string;
  exec_deadline_ms: number;
}

export interface TaskCancelPayload {
  task_id: string;
  reason: string;
}

export type SettleOutcome = 'accepted' | 'rejected' | 'cancelled' | 'failed';

export interface TaskSettledPayload {
  task_id: string;
  outcome: SettleOutcome;
  /** Thay đổi uy tín (nếu gateway gửi kèm). */
  reputation_delta?: number;
  /** Snapshot giá lúc settle (#46/j201) — hub gửi khi outcome = accepted. */
  reward_credits?: number;
}

export type TaskSyncStatus = 'active' | 'cancelled' | 'reassigned';

export interface TaskSyncEntry {
  task_id: string;
  status: TaskSyncStatus;
}

export interface TaskSyncPayload {
  tasks: TaskSyncEntry[];
}

export type { CapabilitySyncPayload as CapabilitySync };

export interface ErrorPayload {
  code: string;
  message: string;
}

export type WelcomeMessage = Envelope<'welcome', WelcomePayload>;
export type PongMessage = Envelope<'pong', PongPayload>;
export type TaskOfferMessage = Envelope<'task_offer', TaskOfferPayload>;
export type TaskAssignMessage = Envelope<'task_assign', TaskAssignPayload>;
export type TaskCancelMessage = Envelope<'task_cancel', TaskCancelPayload>;
export type TaskSettledMessage = Envelope<'task_settled', TaskSettledPayload>;
export type TaskSyncMessage = Envelope<'task_sync', TaskSyncPayload>;
export type CapabilitySyncMessage = Envelope<'capability_sync', CapabilitySyncPayload>;
export type ErrorMessage = Envelope<'error', ErrorPayload>;

export type HubToNestMessage =
  | WelcomeMessage
  | PongMessage
  | TaskOfferMessage
  | TaskAssignMessage
  | TaskCancelMessage
  | TaskSettledMessage
  | TaskSyncMessage
  | CapabilitySyncMessage
  | ErrorMessage;

export type HubToNestType = HubToNestMessage['type'];
