/** Envelope thống nhất của kênh WS Nest — doc 07 §5. */
export const ENVELOPE_VERSION = 1 as const;

/** Phiên bản giao thức gửi trong `hello.protocol_version` (doc 07 §4). */
export const NEST_PROTOCOL_VERSION = '1.0' as const;

export interface Envelope<TType extends string = string, TPayload = unknown> {
  type: TType;
  /** Envelope version — luôn là 1 ở v0.2. */
  v: number;
  /** Id duy nhất của message, dạng `m_…`. */
  msg_id: string;
  /** ISO-8601 UTC. */
  ts: string;
  payload: TPayload;
}

export type ProtocolErrorCode =
  | 'MALFORMED_JSON'
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_VERSION'
  | 'UNKNOWN_MESSAGE'
  | 'INVALID_PAYLOAD';

export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;

  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

export interface CreateEnvelopeOptions {
  /** Tiêm vào để test; mặc định sinh `m_<uuid>` và thời điểm hiện tại. */
  msgId?: string;
  ts?: string;
  version?: number;
}

export function createEnvelope<TType extends string, TPayload>(
  type: TType,
  payload: TPayload,
  options: CreateEnvelopeOptions = {},
): Envelope<TType, TPayload> {
  return {
    type,
    v: options.version ?? ENVELOPE_VERSION,
    msg_id: options.msgId ?? newMessageId(),
    ts: options.ts ?? new Date().toISOString(),
    payload,
  };
}

export function newMessageId(): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  return `m_${uuid}`;
}

export function encodeEnvelope<TType extends string, TPayload>(
  envelope: Envelope<TType, TPayload>,
): string {
  return JSON.stringify(envelope);
}
