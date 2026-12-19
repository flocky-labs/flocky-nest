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

/** Mục trong catalog gateway gửi kèm `welcome` / `capability_sync`. */
export interface CapabilityCatalogEntry {
  capability_id: string;
  contract_version: string;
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

export interface ResultOutput {
  url: string;
  bytes: number;
  sha256: string;
}

export interface SelfCheck {
  passed: boolean;
  details?: string;
}

export interface ResultReadyPayload {
  task_id: string;
  output: ResultOutput;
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
}

export interface PongPayload {
  server_time_ms?: number;
}

export interface InputFileRef {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface TaskOfferPayload {
  task_id: string;
  capability_id: string;
  contract_version: string;
  title: string;
  params: Record<string, unknown>;
  inputs: InputFileRef[];
  bid_deadline_ms: number;
  est_output_mb?: number;
}

export interface TaskAssignPayload {
  task_id: string;
  upload_urls: { result: string };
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
