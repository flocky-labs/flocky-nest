/**
 * Máy trạng thái task phía Nest — doc 07 §6.
 *
 * IDLE ──offer──► OFFERED ──bid──► BIDDING ──assign──► DOWNLOADING ──► EXECUTING
 *                    │(decline)        │(cancel/settled)                   │
 *                    ▼                 ▼                                   ▼
 *                  IDLE             ABORTED/SETTLED                   UPLOADING
 *                                                                          │ upload xong
 *                                                                          ▼
 *                                         SUBMITTED ──task_settled──► SETTLED
 *
 * `SUBMITTED` là chi tiết hiện thực: Nest đã gửi `result_ready`, đang chờ
 * `task_settled` (doc §6 gộp bước chờ này vào UPLOADING → SETTLED).
 * Mọi trạng thái kết thúc (SETTLED / ABORTED) quay về IDLE bằng `release`
 * sau khi đã dọn input (chính sách dữ liệu doc 07 §7).
 */
export type TaskPhase =
  | 'idle'
  | 'offered'
  | 'bidding'
  | 'downloading'
  | 'executing'
  | 'uploading'
  | 'submitted'
  | 'settled'
  | 'aborted';

export type TaskTrigger =
  | 'offer'
  | 'bid'
  | 'decline'
  | 'assign'
  | 'cancel'
  | 'download_complete'
  | 'execute_complete'
  | 'upload_complete'
  | 'settled'
  | 'abort'
  | 'release';

export type TaskTransitionTable = Record<TaskPhase, Partial<Record<TaskTrigger, TaskPhase>>>;

export const TASK_TRANSITIONS: TaskTransitionTable = {
  idle: { offer: 'offered' },
  offered: { bid: 'bidding', decline: 'idle', cancel: 'aborted' },
  bidding: { assign: 'downloading', cancel: 'aborted', settled: 'settled' },
  downloading: { download_complete: 'executing', cancel: 'aborted', abort: 'aborted' },
  executing: { execute_complete: 'uploading', cancel: 'aborted', abort: 'aborted' },
  uploading: { upload_complete: 'submitted', cancel: 'aborted', abort: 'aborted' },
  submitted: { settled: 'settled', cancel: 'aborted', abort: 'aborted' },
  settled: { release: 'idle' },
  aborted: { release: 'idle' },
};

export class IllegalTaskTransitionError extends Error {
  readonly phase: TaskPhase;
  readonly trigger: TaskTrigger;

  constructor(phase: TaskPhase, trigger: TaskTrigger) {
    super(`Không thể "${trigger}" khi task đang ở trạng thái "${phase}"`);
    this.name = 'IllegalTaskTransitionError';
    this.phase = phase;
    this.trigger = trigger;
  }
}

export function nextPhase(phase: TaskPhase, trigger: TaskTrigger): TaskPhase | undefined {
  return TASK_TRANSITIONS[phase][trigger];
}

export class TaskStateMachine {
  #phase: TaskPhase = 'idle';

  get phase(): TaskPhase {
    return this.#phase;
  }

  get isTerminal(): boolean {
    return this.#phase === 'settled' || this.#phase === 'aborted';
  }

  get isActive(): boolean {
    return this.#phase !== 'idle' && !this.isTerminal;
  }

  can(trigger: TaskTrigger): boolean {
    return nextPhase(this.#phase, trigger) !== undefined;
  }

  /** Áp dụng trigger và trả về phase mới; ném lỗi nếu transition không hợp lệ. */
  send(trigger: TaskTrigger): TaskPhase {
    const next = nextPhase(this.#phase, trigger);
    if (next === undefined) throw new IllegalTaskTransitionError(this.#phase, trigger);
    this.#phase = next;
    return next;
  }
}
