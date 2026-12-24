/**
 * Wire adapter "hub-flat" — most với wire format THẬT của flocky-hub
 * (flock-nest codec: serde `tag="type"` snake_case, không envelope v/msg_id/ts).
 *
 * Nesty giữ message model theo doc 07 v2 (envelope). Adapter đổi 2 chiều:
 * - `encodeNestToHubFlat(NestToHubMessage)` → JSON flat hub đọc được
 * - `decodeHubToNestFlat(raw)` → HubToNestMessage (envelope model, đã validate)
 *
 * Mapping chi tiết — journal #44 bước 0 (D1–D16). Hub dùng cho WSS /nest/ws
 * main @ b2e93b6; mock hub trong test vẫn chạy 'envelope'.
 */
import { ENVELOPE_VERSION, ProtocolError, type Envelope } from './envelope.js';
import {
  decodeHubToNest,
  encodeNestToHub,
  type CapabilityDeclaration,
  type HubToNestMessage,
  type NestToHubMessage,
  type TaskSyncEntry,
  type TaskSyncStatus,
} from './index.js';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(code: ProtocolError['code'], message: string): never {
  throw new ProtocolError(code, message);
}

/** CapabilityDeclaration (doc 07) → NestCapabilityEntry hub expects (bỏ `tools`, D2/D6). */
function flattenCapability(cap: CapabilityDeclaration): Obj {
  return {
    capability_id: cap.capability_id,
    contract_version: cap.contract_version,
    input_max_mb: cap.accepts.input_max_mb,
    formats: cap.accepts.formats,
  };
}

function flattenManifest(message: Extract<NestToHubMessage, { type: 'hello' | 'capability_update' }>): {
  capabilities: Obj[];
  contractVersion: string;
} {
  const capabilities = message.payload.capability_manifest.capabilities;
  return {
    capabilities: capabilities.map(flattenCapability),
    contractVersion: capabilities[0]?.contract_version ?? '1.0',
  };
}

/** Nesty SelfCheck {passed} → hub self_check Value đọc `pass` boolean (D5). */
function selfCheckToHub(selfCheck: { passed: boolean; details?: string }): Obj {
  const out: Obj = { pass: selfCheck.passed };
  if (selfCheck.details !== undefined) out.details = selfCheck.details;
  return out;
}

/** Encode message nest → hub theo flat format của hub. Validate model trước khi đổi. */
export function encodeNestToHubFlat(message: NestToHubMessage): string {
  // Validate theo doc 07 v2 trước — ném ProtocolError nếu model sai shape.
  encodeNestToHub(message);

  const flat: Obj = { type: message.type };
  switch (message.type) {
    case 'hello': {
      const { capabilities, contractVersion } = flattenManifest(message);
      flat.token = message.payload.token;
      flat.name = message.payload.hardware_manifest.nest_name || '';
      flat.hardware_manifest = message.payload.hardware_manifest;
      flat.capabilities = capabilities;
      flat.contract_version = contractVersion;
      break;
    }
    case 'ping':
      flat.free_slots = message.payload.free_slots;
      break;
    case 'bid':
      flat.task_id = message.payload.task_id;
      flat.est_wait_ms = message.payload.est_wait_ms;
      flat.est_exec_ms = message.payload.est_exec_ms;
      flat.model_variant = message.payload.model_variant;
      flat.slot = message.payload.slot;
      break;
    case 'result_ready':
      flat.task_id = message.payload.task_id;
      flat.output_file_id = message.payload.output_file_id;
      flat.declared_sha256 = message.payload.declared_sha256;
      flat.metrics = message.payload.metrics;
      flat.self_check = selfCheckToHub(message.payload.self_check);
      break;
    case 'capability_update':
      flat.capabilities = flattenManifest(message).capabilities;
      break;
    case 'bye':
      break;
  }
  return JSON.stringify(flat);
}

/** TaskStatus hub (string hoặc {"failed": reason}) → nesty TaskSyncStatus (D14). */
export function normalizeTaskSyncStatus(status: unknown): TaskSyncStatus {
  if (typeof status === 'string') {
    if (status === 'cancelled' || status === 'failed') return 'cancelled';
    if (status === 'reassigned') return 'reassigned';
  }
  // {"failed": "no_bidder"} hoặc các trạng thái chưa kết thúc (created/racing/
  // executing/awaiting_acceptance/completed) → active/cancelled tương ứng.
  if (isObj(status)) return 'cancelled';
  return 'active';
}

/** Decode JSON flat hub gửi xuống về envelope model + validate đầy đủ. */
export function decodeHubToNestFlat(raw: string | Uint8Array): HubToNestMessage {
  const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    fail('MALFORMED_JSON', 'message is not valid JSON');
  }
  if (!isObj(data) || typeof data.type !== 'string') {
    fail('INVALID_ENVELOPE', 'hub-flat: expected a JSON object with "type"');
  }

  const envelope: Envelope = {
    type: data.type as Envelope['type'],
    v: ENVELOPE_VERSION,
    msg_id: 'hub-flat',
    ts: new Date().toISOString(),
    payload: {},
  };

  switch (data.type) {
    case 'welcome':
      envelope.payload = {
        session_id: data.session_id,
        contract_version: data.contract_version,
        server_time_ms: data.server_time_ms,
      };
      break;
    case 'pong':
      envelope.payload = { server_time_ms: data.server_time_ms };
      break;
    case 'task_offer': {
      const inputs = Array.isArray(data.inputs) ? data.inputs : [];
      envelope.payload = {
        task_id: data.task_id,
        capability_id: data.capability_id,
        title: data.title,
        params: isObj(data.params) ? data.params : {},
        inputs: inputs.map((input) => {
          if (!isObj(input)) return input;
          // hub InputFileRef: {file_id, url, bytes, sha256} — giữ nguyên, name undefined
          return { file_id: input.file_id, url: input.url, bytes: input.bytes, sha256: input.sha256 };
        }),
        bid_deadline_ms: data.bid_deadline_ms,
      };
      break;
    }
    case 'task_assign':
      envelope.payload = {
        task_id: data.task_id,
        output_file_id: data.output_file_id,
        output_upload_url: data.output_upload_url,
        exec_deadline_ms: data.exec_deadline_ms,
      };
      break;
    case 'task_cancel':
      envelope.payload = { task_id: data.task_id, reason: data.reason };
      break;
    case 'task_settled':
      envelope.payload = {
        task_id: data.task_id,
        outcome: data.outcome,
        // j201: snapshot reward lúc settle — pass-through khi hub gửi kèm.
        ...(typeof data.reward_credits === 'number' ? { reward_credits: data.reward_credits } : {}),
      };
      break;
    case 'task_sync': {
      // hub: {active:[{task_id, status: TaskStatus}]} → nesty {tasks:[…]} status chuẩn hoá (D14)
      const entries = Array.isArray(data.active)
        ? data.active
        : Array.isArray(data.tasks)
          ? data.tasks
          : [];
      envelope.payload = {
        tasks: entries
          .filter(isObj)
          .map(
            (entry): TaskSyncEntry => ({
              task_id: String(entry.task_id),
              status: normalizeTaskSyncStatus(entry.status),
            }),
          ),
      };
      break;
    }
    case 'capability_sync':
      envelope.payload = { catalog: Array.isArray(data.catalog) ? data.catalog : [] };
      break;
    case 'error':
      envelope.payload = { code: data.code, message: data.message };
      break;
    default:
      fail('UNKNOWN_MESSAGE', `message from hub is not part of the Nest Protocol: "${String(data.type)}"`);
  }

  // Qua decoder chuẩn của protocol — validate payload + trả message đã type.
  return decodeHubToNest(JSON.stringify(envelope));
}
