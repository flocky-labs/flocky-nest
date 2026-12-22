import type { ClientSnapshot, LogEntry, ProvisionResult } from '@nesty/nest-client';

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

export interface DesktopState {
  config: PublicConfig;
  snapshot: ClientSnapshot | null;
  logs: LogEntry[];
  availableProviders: ProviderInfo[];
  notice: string | null;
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
}
