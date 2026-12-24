import { ENVELOPE_VERSION, ProtocolError, encodeEnvelope, type Envelope } from './envelope.js';
import type {
  BidMessage,
  ByeMessage,
  CapabilitySyncMessage,
  CapabilityUpdateMessage,
  ErrorMessage,
  HelloMessage,
  HubToNestMessage,
  HubToNestType,
  NestToHubMessage,
  NestToHubType,
  PingMessage,
  PongMessage,
  ResultReadyMessage,
  TaskAssignMessage,
  TaskCancelMessage,
  TaskOfferMessage,
  TaskSettledMessage,
  TaskSyncMessage,
  WelcomeMessage,
} from './messages.js';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(code: ProtocolError['code'], message: string): never {
  throw new ProtocolError(code, message);
}

function requireString(obj: Obj, key: string, path: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || v.length === 0) {
    fail('INVALID_PAYLOAD', `${path}.${key}: must be a non-empty string`);
  }
  return v;
}

function optionalString(obj: Obj, key: string, path: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') fail('INVALID_PAYLOAD', `${path}.${key}: must be a string`);
  return v;
}

function requireNumber(obj: Obj, key: string, path: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    fail('INVALID_PAYLOAD', `${path}.${key}: must be a finite number`);
  }
  return v;
}

function requireNonNegativeNumber(obj: Obj, key: string, path: string): number {
  const n = requireNumber(obj, key, path);
  if (n < 0) fail('INVALID_PAYLOAD', `${path}.${key}: must not be negative`);
  return n;
}

function requireObject(obj: Obj, key: string, path: string): Obj {
  const v = obj[key];
  if (!isObj(v)) fail('INVALID_PAYLOAD', `${path}.${key}: must be an object`);
  return v;
}

function requireArray(obj: Obj, key: string, path: string): unknown[] {
  const v = obj[key];
  if (!Array.isArray(v)) fail('INVALID_PAYLOAD', `${path}.${key}: must be an array`);
  return v;
}

function requireBoolean(obj: Obj, key: string, path: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') fail('INVALID_PAYLOAD', `${path}.${key}: must be a boolean`);
  return v;
}

function requireOneOf<T extends string>(obj: Obj, key: string, path: string, allowed: readonly T[]): T {
  const v = obj[key];
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail('INVALID_PAYLOAD', `${path}.${key}: must be one of ${allowed.join(' | ')}`);
  }
  return v as T;
}

/* -------------------------------------------------------------------------- */
/* Envelope                                                                    */
/* -------------------------------------------------------------------------- */

/** Parse + kiểm tra envelope theo doc 07 §5. Ném `ProtocolError` khi không hợp lệ. */
export function parseEnvelope(raw: string | Uint8Array): Envelope {
  const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    fail('MALFORMED_JSON', 'message is not valid JSON');
  }
  if (!isObj(data)) fail('INVALID_ENVELOPE', 'envelope must be a JSON object');
  if (typeof data.type !== 'string' || data.type.length === 0) {
    fail('INVALID_ENVELOPE', 'envelope.type: must be a non-empty string');
  }
  if (typeof data.v !== 'number') fail('INVALID_ENVELOPE', 'envelope.v: must be a number');
  if (data.v !== ENVELOPE_VERSION) {
    fail('UNSUPPORTED_VERSION', `envelope.v=${data.v} is not supported (supported: v=${ENVELOPE_VERSION})`);
  }
  if (typeof data.msg_id !== 'string' || data.msg_id.length === 0) {
    fail('INVALID_ENVELOPE', 'envelope.msg_id: must be a non-empty string');
  }
  if (typeof data.ts !== 'string' || Number.isNaN(Date.parse(data.ts))) {
    fail('INVALID_ENVELOPE', 'envelope.ts: must be an ISO-8601 timestamp');
  }
  if (!isObj(data.payload)) fail('INVALID_ENVELOPE', 'envelope.payload: must be an object');
  return data as unknown as Envelope;
}

/* -------------------------------------------------------------------------- */
/* Payload validators — gw → nest                                              */
/* -------------------------------------------------------------------------- */

function validateCapabilityManifest(value: unknown, path: string): void {
  if (!isObj(value)) fail('INVALID_PAYLOAD', `${path}: must be an object`);
  const caps = requireArray(value, 'capabilities', path);
  caps.forEach((cap, i) => {
    const p = `${path}.capabilities[${i}]`;
    if (!isObj(cap)) fail('INVALID_PAYLOAD', `${p}: must be an object`);
    requireString(cap, 'capability_id', p);
    requireString(cap, 'contract_version', p);
    const tools = requireArray(cap, 'tools', p);
    tools.forEach((tool, j) => {
      if (!isObj(tool)) fail('INVALID_PAYLOAD', `${p}.tools[${j}]: must be an object`);
      requireString(tool, 'name', `${p}.tools[${j}]`);
      requireString(tool, 'version', `${p}.tools[${j}]`);
    });
    const accepts = requireObject(cap, 'accepts', p);
    requireNonNegativeNumber(accepts, 'input_max_mb', `${p}.accepts`);
    requireArray(accepts, 'formats', `${p}.accepts`);
  });
}

function validateCapabilitySync(payload: Obj, path: string): void {
  const catalog = requireArray(payload, 'catalog', path);
  catalog.forEach((entry, i) => {
    const p = `${path}.catalog[${i}]`;
    if (!isObj(entry)) fail('INVALID_PAYLOAD', `${p}: must be an object`);
    requireString(entry, 'capability_id', p);
    // contract_version tuỳ chọn — flocky-hub không gửi trường này (#44 D15).
    optionalString(entry, 'contract_version', p);
  });
}

function validateHubToNestPayload(type: string, payload: Obj): void {
  const path = `payload(${type})`;
  switch (type) {
    case 'welcome': {
      requireString(payload, 'session_id', path);
      optionalString(payload, 'contract_version', path);
      if (payload.server_time_ms !== undefined) requireNumber(payload, 'server_time_ms', path);
      if (payload.capability_sync !== undefined) {
        if (!isObj(payload.capability_sync)) fail('INVALID_PAYLOAD', `${path}.capability_sync: must be an object`);
        validateCapabilitySync(payload.capability_sync, `${path}.capability_sync`);
      }
      break;
    }
    case 'pong': {
      if (payload.server_time_ms !== undefined) requireNumber(payload, 'server_time_ms', path);
      break;
    }
    case 'task_offer': {
      requireString(payload, 'task_id', path);
      requireString(payload, 'capability_id', path);
      // contract_version tuỳ chọn — flocky-hub không gửi (#44 D10).
      optionalString(payload, 'contract_version', path);
      requireString(payload, 'title', path);
      requireObject(payload, 'params', path);
      const inputs = requireArray(payload, 'inputs', path);
      inputs.forEach((input, i) => {
        const p = `${path}.inputs[${i}]`;
        if (!isObj(input)) fail('INVALID_PAYLOAD', `${p}: must be an object`);
        // name/file_id: có một trong hai — hub gửi file_id, doc 07 v2 dùng name.
        if (input.name === undefined && input.file_id === undefined) {
          fail('INVALID_PAYLOAD', `${p}: must have "name" or "file_id"`);
        }
        if (input.name !== undefined) requireString(input, 'name', p);
        if (input.file_id !== undefined) requireString(input, 'file_id', p);
        requireString(input, 'url', p);
        requireNonNegativeNumber(input, 'bytes', p);
        requireString(input, 'sha256', p);
      });
      requireNonNegativeNumber(payload, 'bid_deadline_ms', path);
      if (payload.est_output_mb !== undefined) requireNumber(payload, 'est_output_mb', path);
      break;
    }
    case 'task_assign': {
      requireString(payload, 'task_id', path);
      requireString(payload, 'output_file_id', path);
      requireString(payload, 'output_upload_url', path);
      requireNonNegativeNumber(payload, 'exec_deadline_ms', path);
      break;
    }
    case 'task_cancel': {
      requireString(payload, 'task_id', path);
      requireString(payload, 'reason', path);
      break;
    }
    case 'task_settled': {
      requireString(payload, 'task_id', path);
      requireOneOf(payload, 'outcome', path, ['accepted', 'rejected', 'cancelled', 'failed'] as const);
      if (payload.reputation_delta !== undefined) requireNumber(payload, 'reputation_delta', path);
      break;
    }
    case 'task_sync': {
      const tasks = requireArray(payload, 'tasks', path);
      tasks.forEach((task, i) => {
        const p = `${path}.tasks[${i}]`;
        if (!isObj(task)) fail('INVALID_PAYLOAD', `${p}: must be an object`);
        requireString(task, 'task_id', p);
        requireOneOf(task, 'status', p, ['active', 'cancelled', 'reassigned'] as const);
      });
      break;
    }
    case 'capability_sync':
      validateCapabilitySync(payload, path);
      break;
    case 'error': {
      requireString(payload, 'code', path);
      requireString(payload, 'message', path);
      break;
    }
    default:
      fail('UNKNOWN_MESSAGE', `message from hub is not part of the Nest Protocol: "${type}"`);
  }
}

/* -------------------------------------------------------------------------- */
/* Payload validators — nest → gw                                              */
/* -------------------------------------------------------------------------- */

function validateNestToHubPayload(type: string, payload: Obj): void {
  const path = `payload(${type})`;
  switch (type) {
    case 'hello': {
      requireString(payload, 'token', path);
      requireString(payload, 'protocol_version', path);
      validateCapabilityManifest(payload.capability_manifest, `${path}.capability_manifest`);
      const hw = requireObject(payload, 'hardware_manifest', path);
      requireString(hw, 'nest_name', `${path}.hardware_manifest`);
      requireNonNegativeNumber(hw, 'max_concurrent_tasks', `${path}.hardware_manifest`);
      break;
    }
    case 'ping': {
      requireNonNegativeNumber(payload, 'free_slots', path);
      if (payload.load !== undefined) {
        if (!isObj(payload.load)) fail('INVALID_PAYLOAD', `${path}.load: must be an object`);
        requireNumber(payload.load, 'cpu_pct', `${path}.load`);
        if (payload.load.gpu_pct !== null && payload.load.gpu_pct !== undefined) {
          requireNumber(payload.load, 'gpu_pct', `${path}.load`);
        }
      }
      break;
    }
    case 'bid': {
      requireString(payload, 'task_id', path);
      requireNonNegativeNumber(payload, 'est_wait_ms', path);
      requireNonNegativeNumber(payload, 'est_exec_ms', path);
      if (payload.model_variant !== null && typeof payload.model_variant !== 'string') {
        fail('INVALID_PAYLOAD', `${path}.model_variant: must be a string or null`);
      }
      requireNonNegativeNumber(payload, 'slot', path);
      break;
    }
    case 'result_ready': {
      requireString(payload, 'task_id', path);
      requireString(payload, 'output_file_id', path);
      requireString(payload, 'declared_sha256', path);
      requireObject(payload, 'metrics', path);
      const selfCheck = requireObject(payload, 'self_check', path);
      requireBoolean(selfCheck, 'passed', `${path}.self_check`);
      optionalString(selfCheck, 'details', `${path}.self_check`);
      break;
    }
    case 'capability_update': {
      validateCapabilityManifest(payload.capability_manifest, `${path}.capability_manifest`);
      break;
    }
    case 'bye':
      break;
    default:
      fail('UNKNOWN_MESSAGE', `message from nest is not part of the Nest Protocol: "${type}"`);
  }
}

/* -------------------------------------------------------------------------- */
/* Public decode / encode                                                      */
/* -------------------------------------------------------------------------- */

const HUB_TO_NEST_TYPES: readonly HubToNestType[] = [
  'welcome',
  'pong',
  'task_offer',
  'task_assign',
  'task_cancel',
  'task_settled',
  'task_sync',
  'capability_sync',
  'error',
];

const NEST_TO_HUB_TYPES: readonly NestToHubType[] = [
  'hello',
  'ping',
  'bid',
  'result_ready',
  'capability_update',
  'bye',
];

/** Decode message hub gửi xuống Nest. */
export function decodeHubToNest(raw: string | Uint8Array): HubToNestMessage {
  const env = parseEnvelope(raw);
  validateHubToNestPayload(env.type, env.payload as Obj);
  return env as unknown as HubToNestMessage;
}

/** Decode message Nest gửi lên hub (dùng cho mock hub khi test). */
export function decodeNestToHub(raw: string | Uint8Array): NestToHubMessage {
  const env = parseEnvelope(raw);
  validateNestToHubPayload(env.type, env.payload as Obj);
  return env as unknown as NestToHubMessage;
}

export function encodeHubToNest(message: HubToNestMessage): string {
  if (!HUB_TO_NEST_TYPES.includes(message.type)) {
    fail('UNKNOWN_MESSAGE', `not a hub → nest message: "${String(message.type)}"`);
  }
  validateHubToNestPayload(message.type, message.payload as Obj);
  return encodeEnvelope(message as unknown as Envelope);
}

export function encodeNestToHub(message: NestToHubMessage): string {
  if (!NEST_TO_HUB_TYPES.includes(message.type)) {
    fail('UNKNOWN_MESSAGE', `not a nest → hub message: "${String(message.type)}"`);
  }
  validateNestToHubPayload(message.type, message.payload as Obj);
  return encodeEnvelope(message as unknown as Envelope);
}

export type {
  BidMessage,
  ByeMessage,
  CapabilitySyncMessage,
  CapabilityUpdateMessage,
  ErrorMessage,
  HelloMessage,
  PingMessage,
  PongMessage,
  ResultReadyMessage,
  TaskAssignMessage,
  TaskCancelMessage,
  TaskOfferMessage,
  TaskSettledMessage,
  TaskSyncMessage,
  WelcomeMessage,
};
