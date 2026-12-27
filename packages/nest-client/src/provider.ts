import type {
  CapabilityAccepts,
  CapabilityDeclaration,
  CapabilityManifest,
  CapabilityTool,
  TaskOfferPayload,
} from '@nesty/protocol';

/** Input đã tải về máy, xác minh sha256 và ghi ra đĩa tạm. */
export interface MaterializedInput {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
}

export interface TaskEstimate {
  est_wait_ms: number;
  est_exec_ms: number;
  model_variant?: string | null;
}

export interface TaskContext {
  taskId: string;
  capabilityId: string;
  contractVersion: string;
  params: Record<string, unknown>;
  inputs: MaterializedInput[];
  /** Thư mục riêng của task — Nesty xoá sau khi task settled/aborted (doc 07 §7). */
  workDir: string;
  signal: AbortSignal;
  /** Thời điểm hết hạn thực thi (epoch ms). */
  deadlineAt: number;
}

export interface ProviderResult {
  output: { data: Uint8Array; filename?: string; contentType?: string };
  metrics?: Record<string, unknown>;
  selfCheck?: { passed: boolean; details?: string };
}

/**
 * Một capability chạy local mà Nest expose ra mạng (doc 04 §3, doc 07 §3).
 * Provider tự chịu trách nhiệm sandbox tool bên trong `execute`.
 */
export interface CapabilityProvider {
  readonly capabilityId: string;
  readonly contractVersion: string;
  readonly tools: CapabilityTool[];
  readonly accepts: CapabilityAccepts;
  /** Giai đoạn 1 của racing: chỉ ước lượng metadata, KHÔNG tốn compute (doc 07 §5). */
  estimate(input: { offer: TaskOfferPayload; freeSlots: number }): TaskEstimate;
  /**
   * Kiểm hoàn tất thứ hai SAU khi có estimate — trả về lý do từ chối (nest
   * KHÔNG bid → hub hết hạn offer cho task này, client nhận lỗi rõ ràng ở
   * vòng đặt task) hoặc null để bid. Dùng cho ràng buộc exec budget: task
   * ước vượt ngân sách phải bị REJECT NGAY LÚC NHẬN thay vì nhận rồi
   * cancel-refund giữa chừng (finding 2, wave nest-upgrade 27/12).
   */
  rejectsOffer?(input: { offer: TaskOfferPayload; estimate: TaskEstimate }): string | null;
  /** Giai đoạn 2: chạy tool thật và trả output. */
  execute(ctx: TaskContext): Promise<ProviderResult>;
}

export type OfferAcceptance = { ok: true } | { ok: false; reason: string };

/** Kiểm tra offer có nằm trong phạm vi provider khai báo không (doc 07 §3). */
export function acceptsOffer(provider: CapabilityProvider, offer: TaskOfferPayload): OfferAcceptance {
  if (provider.capabilityId !== offer.capability_id) {
    return { ok: false, reason: 'capability_mismatch' };
  }
  // Hub không gửi contract_version trong offer (#44 D10) — chỉ kiểm khi hub gửi.
  if (offer.contract_version !== undefined && provider.contractVersion !== offer.contract_version) {
    return { ok: false, reason: 'contract_version_mismatch' };
  }
  const maxBytes = provider.accepts.input_max_mb * 1024 * 1024;
  const wildcardFormat = provider.accepts.formats.includes('*');
  for (const input of offer.inputs) {
    if (input.bytes > maxBytes) {
      return { ok: false, reason: 'input_too_large' };
    }
    if (!wildcardFormat) {
      // Hub gửi file_id thay vì name — khi không suy được đuôi file thì chấp nhận (D10).
      const label = input.name ?? input.file_id;
      if (label !== undefined) {
        const ext = extensionOf(label);
        if (ext !== '' && !provider.accepts.formats.includes(ext)) {
          return { ok: false, reason: 'input_format_unsupported' };
        }
      }
    }
  }
  return { ok: true };
}

export function extensionOf(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function declarationOf(provider: CapabilityProvider): CapabilityDeclaration {
  return {
    capability_id: provider.capabilityId,
    contract_version: provider.contractVersion,
    tools: provider.tools,
    accepts: provider.accepts,
  };
}

export function manifestOf(providers: Iterable<CapabilityProvider>): CapabilityManifest {
  return { capabilities: Array.from(providers, declarationOf) };
}
