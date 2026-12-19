/** Backoff kết nối lại — doc 07 §4: 1s → 2s → 4s … tối đa 60s, kèm jitter. */
export interface BackoffOptions {
  /** Delay của lần thử đầu tiên (mặc định 1000ms). */
  baseMs?: number;
  /** Trần delay (mặc định 60000ms). */
  maxMs?: number;
  /** Biên jitter tương đối, 0..1 (mặc định 0.2 = ±20%). */
  jitter?: number;
}

export const DEFAULT_BACKOFF: Required<BackoffOptions> = {
  baseMs: 1000,
  maxMs: 60_000,
  jitter: 0.2,
};

/**
 * Delay cho lần reconnect thứ `attempt` (0-based).
 * `random` trả về [0, 1) — tiêm bản giả lập khi test.
 */
export function backoffDelay(
  attempt: number,
  options: BackoffOptions = {},
  random: () => number = Math.random,
): number {
  const { baseMs, maxMs, jitter } = { ...DEFAULT_BACKOFF, ...options };
  const exponent = Math.max(0, Math.floor(attempt));
  const exp = Math.min(maxMs, baseMs * 2 ** exponent);
  const factor = 1 - jitter + random() * jitter * 2;
  return Math.round(Math.min(maxMs, Math.max(0, exp * factor)));
}
