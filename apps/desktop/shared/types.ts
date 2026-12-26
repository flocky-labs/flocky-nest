import type { ClientSnapshot, LogEntry, ProvisionResult } from '@nesty/nest-client';

/** Brand kit v2 theming switch — giá trị của html[data-theme]. */
export type ThemeName = 'light' | 'dark';

export interface ProviderInfo {
  id: string;
  label: string;
  description: string;
  /** false = đã nằm trong danh mục nhưng chưa có provider thật trong bản này. */
  implemented: boolean;
}

export interface PublicConfig {
  hubUrl: string;
  name: string;
  slots: number;
  enabledProviders: string[];
  hasToken: boolean;
}

/**
 * Tổng "credits earned" phiên này (#47). Hợp đồng task_settled hiện chỉ có
 * outcome — chưa mang số credits (protocol scaffold #44, bổ sung reward
 * thuộc #46). Main process đếm task settled `accepted`; khi protocol thêm
 * `reward_credits` thì mở rộng thành tổng số credits thật.
 */
export interface CreditsSummary {
  tasksAccepted: number;
  /** Tổng reward_credits thật từ task_settled (0 khi hub chưa gửi field này). */
  creditsEarned: number;
  updatedAt: number | null;
}

export interface DesktopState {
  config: PublicConfig;
  snapshot: ClientSnapshot | null;
  logs: LogEntry[];
  availableProviders: ProviderInfo[];
  notice: string | null;
  credits: CreditsSummary;
}

export interface ConnectRequest {
  hubUrl: string;
  name: string;
  slots: number;
  enabledProviders: string[];
  /** Bỏ trống để dùng token đã lưu an toàn từ lần trước. */
  token?: string;
}

export interface ProvisionRequest {
  /** API key `fk_…` có scope `nest:provision` — lấy từ trang web Flocky. */
  apiKey: string;
  name: string;
  /** Bỏ trống dùng hub đã cấu hình. Ví dụ local dev: ws://127.0.0.1:8080/nest/ws. */
  hubUrl?: string;
}

/** Earnings — mirror của GET /nests/me/earnings (doc 11 §9.4, hub flocky-api). */
export interface EarningsTotals {
  earned_all_time: number;
  earned_7d: number;
  jobs_completed: number;
  jobs_failed: number;
}

export interface EarningsByPipeline {
  capability_id: string;
  earned: number;
  jobs: number;
}

export interface EarningsDaily {
  date: string;
  earned: number;
  jobs: number;
  /** Per-capability split of the day (wave 15) — empty on zero-filled days. */
  by_pipeline: EarningsByPipeline[];
}

export interface EarningsBalance {
  available: number;
  pending: number;
}

/** v1 display-only — payout chưa mở (Nolan: hiển thị-only). */
export interface EarningsReport {
  totals: EarningsTotals;
  by_pipeline: EarningsByPipeline[];
  daily: EarningsDaily[];
  balance: EarningsBalance;
  payout_history: Array<Record<string, unknown>>;
}

export interface EarningsResult {
  ok: boolean;
  report: EarningsReport | null;
  error: string | null;
}

/**
 * One job-history row — mirror of `GET /nests/me/jobs` (hub flocky-api
 * `NestJobRow`, wave 15): tasks the owner's nests submitted results for,
 * newest first. `state` is the hub-side user-facing mapping (§4.3); the app
 * renders it verbatim, never re-derives it.
 */
export interface NestJobRow {
  task_id: string;
  capability_id: string;
  title: string;
  /** Raw task status (created/racing/executing/…/failed). */
  status: string;
  /** Hub mapping: queued | running | done | failed. */
  state: 'queued' | 'running' | 'done' | 'failed';
  nest_id: string;
  price_credits: number;
  reward_credits: number;
  created_at_ms: number;
  /** Settle timestamp when terminal, null while in flight. */
  settled_at_ms: number | null;
}

export interface JobsPage {
  jobs: NestJobRow[];
  /** Cursor for the next page (last task id) — null when exhausted. */
  next_cursor: string | null;
}

export interface JobsResult {
  ok: boolean;
  page: JobsPage | null;
  error: string | null;
}

/** API preload expose cho renderer qua `window.nesty`. */
export interface NestyBridge {
  getState(): Promise<DesktopState>;
  onState(listener: (state: DesktopState) => void): () => void;
  connect(request: ConnectRequest): Promise<void>;
  disconnect(): Promise<void>;
  setProvider(id: string, enabled: boolean): Promise<void>;
  /** Đổi API key `fk_` lấy device token `fkn_` (onboarding — UI cho Leo). */
  provision(request: ProvisionRequest): Promise<ProvisionResult>;
  /** Earnings từ GET /nests/me/earnings (token fkn_, scope nest:earnings — doc 11 §9.4). */
  getEarnings(): Promise<EarningsResult>;
  /**
   * Một trang job history từ GET /nests/me/jobs (token fkn_, scope
   * nest:earnings — AC14). `cursor` null → trang đầu; `next_cursor` của
   * trang trước để lấy trang kế (newest first).
   */
  getJobs(cursor: string | null): Promise<JobsResult>;
  /** Version ứng dụng (app.getVersion()) — badge + footer dùng, hết hardcode. */
  getAppVersion(): Promise<string>;
  /** Theme hiện tại theo nativeTheme ('light' | 'dark') — bootstrap 1 lần. */
  getTheme(): Promise<ThemeName>;
  /** Push mỗi khi nativeTheme.updated — renderer set html[data-theme]. */
  onThemeChanged(listener: (theme: ThemeName) => void): () => void;
}
