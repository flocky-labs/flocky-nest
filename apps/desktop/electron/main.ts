import { app, BrowserWindow, ipcMain, nativeImage, nativeTheme, safeStorage, Menu, Tray } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NestClient,
  createMockProvider,
  provisionNest,
  type CapabilityProvider,
  type ClientSnapshot,
  type LogEntry,
  type ProvisionResult,
  type TaskSnapshot,
} from '@nesty/nest-client';
import type { HardwareManifest } from '@nesty/protocol';
import { PROVIDER_CATALOG } from '../shared/catalog.js';
// #54 (D4): bg_remove chạy trong worker thread qua @nesty/bg-remove (u2netp ONNX local).
// external trong build-electron.mjs — native module không bundle được; bundle CJS cũng
// vỡ import.meta.url trong bg-remove index, nên để chạy từ dist ESM thật của package.
import { createBgRemoveProvider } from '@nesty/bg-remove';
import type {
  ConnectRequest,
  DesktopState,
  CreditsSummary,
  EarningsReport,
  EarningsResult,
  JobsPage,
  JobsResult,
  ProvisionRequest,
  PublicConfig,
} from '../shared/types.js';

interface StoredConfig {
  hubUrl: string;
  name: string;
  slots: number;
  enabledProviders: string[];
  tokenEnc: string | null;
}

const LOG_LIMIT = 300;
/**
 * Default hub = Flocky staging (wave 15 — tunnel api-pipelines.nolanle.dev
 * → staging pipelines). earnings/jobs REST derive their base URL from this
 * same config value (ws→http swap) — 127.0.0.1 is never assumed.
 */
const DEFAULT_CONFIG: StoredConfig = {
  hubUrl: 'wss://api-pipelines.nolanle.dev/nest/ws',
  name: `Nest-${os.hostname()}`,
  slots: 2,
  enabledProviders: ['mock.echo', 'bg_remove'],
  tokenEnc: null,
};

let win: BrowserWindow | null = null;
let client: NestClient | null = null;
let config: StoredConfig = { ...DEFAULT_CONFIG };
let snapshot: ClientSnapshot | null = null;
let logs: LogEntry[] = [];
let notice: string | null = null;
let credits: CreditsSummary = { tasksAccepted: 0, creditsEarned: 0, updatedAt: null };
/** N2 (#53): task_id đã đếm trong phiên — chặn emit trùng (transition + task_sync). */
const countedTaskIds = new Set<string>();
let tray: Tray | null = null;
let quitting = false;

/** 16×16 chấm amber trên nền trong — icon tray của Nesty (brand kit v1.1). */
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAATElEQVR4nGNgoCXQ05D7D8Nka3yx2PY/0QYha8KF8RpESDOyIWRrxmkIRQYQ43e8YUGqZgxXUOyCgQ9EqqQDqqREdINIzgv4DMKlBgAZ8H93DCwtgQAAAABJRU5ErkJggg==';

function configPath(): string {
  return path.join(app.getPath('userData'), 'nesty-config.json');
}

function workDir(): string {
  const dir = path.join(app.getPath('userData'), 'work');
  mkdirSync(dir, { recursive: true });
  return dir;
}

let memoryToken: string | null = null;

/**
 * Mã hoá token qua safeStorage. FAIL-CLOSED (#44, điều kiện bảo mật Max):
 * máy không có keychain/secret service → trả null, KHÔNG persist token —
 * token chỉ giữ trong bộ nhớ, người dùng đăng nhập lại sau khi restart.
 */
function encryptToken(token: string): string | null {
  if (!safeStorage.isEncryptionAvailable()) {
    memoryToken = token;
    return null;
  }
  return `safe:${safeStorage.encryptString(token).toString('base64')}`;
}

function decryptToken(enc: string | null): string | undefined {
  if (!enc) return memoryToken ?? undefined;
  try {
    if (enc.startsWith('safe:') && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(enc.slice(5), 'base64'));
    }
    // 'b64:' là fallback plaintext đã bị bỏ — coi như chưa có token (fail-closed).
  } catch {
    // keychain đổi / dữ liệu hỏng → coi như chưa có token
  }
  return memoryToken ?? undefined;
}

function loadConfig(): void {
  try {
    const raw = JSON.parse(readFileSync(configPath(), 'utf8')) as Partial<StoredConfig>;
    config = {
      ...DEFAULT_CONFIG,
      ...raw,
      enabledProviders: Array.isArray(raw.enabledProviders)
        ? raw.enabledProviders
        : DEFAULT_CONFIG.enabledProviders,
    };
  } catch {
    config = { ...DEFAULT_CONFIG };
  }
}

function saveConfig(): void {
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
}

function publicConfig(): PublicConfig {
  return {
    hubUrl: config.hubUrl,
    name: config.name,
    slots: config.slots,
    enabledProviders: [...config.enabledProviders],
    hasToken: Boolean(decryptToken(config.tokenEnc)),
  };
}

function noticeOf(): string | null {
  return notice;
}

function buildState(): DesktopState {
  return {
    config: publicConfig(),
    snapshot,
    logs: [...logs],
    availableProviders: PROVIDER_CATALOG,
    notice,
    credits,
  };
}

function pushState(): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send('nesty:state', buildState());
  }
  updateTray();
}

/**
 * Nguồn models cho @nesty/pipelines (doc 11 §11): manifest.json + file model cùng
 * một dir. Thứ tự: NESTY_MODELS_DIR → resources/models (packaged) → ../models (dev).
 * Không có manifest → null (bg_remove rơi về u2netp, upscale không khai báo).
 */
async function pipelineModelSetup(): Promise<{
  manifest: Awaited<ReturnType<typeof import('@nesty/pipelines').readManifestFile>>;
  resolver: import('@nesty/pipelines').ModelResolver;
} | null> {
  const { existsSync } = await import('node:fs');
  const candidates = [
    ...(process.env.NESTY_MODELS_DIR ? [process.env.NESTY_MODELS_DIR] : []),
    app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(__dirname, '..', 'models'),
  ];
  const dir = candidates.find((candidate) => existsSync(path.join(candidate, 'manifest.json')));
  if (!dir) return null;
  const { ModelResolver, readManifestFile } = await import('@nesty/pipelines');
  const manifest = await readManifestFile(path.join(dir, 'manifest.json'));
  return { manifest, resolver: new ModelResolver({ manifest, localDir: dir }) };
}

async function buildProviders(enabledIds: string[]): Promise<CapabilityProvider[]> {
  const providers: CapabilityProvider[] = [];
  if (enabledIds.includes('mock.echo')) providers.push(createMockProvider());
  const wantsPipelines = enabledIds.some((id) => ['bg_remove', 'upscale_2x', 'upscale_4x'].includes(id));
  const setup = wantsPipelines ? await pipelineModelSetup() : null;
  if (enabledIds.includes('bg_remove')) {
    if (setup) {
      // Phase 2 (doc 11 §11): ISNet qua @nesty/pipelines khi models đã cấu hình —
      // thay runner u2netp placeholder của Phase 1.
      const { createBgRemoveProvider } = await import('@nesty/pipelines');
      providers.push(createBgRemoveProvider({ resolver: setup.resolver }));
    } else {
      // #54 (D4): modelPath tường minh — defaultModelPath trong @nesty/bg-remove dùng
      // new URL(rel, import.meta.url) vỡ khi bundle CJS (esbuild shim ERR_INVALID_URL).
      providers.push(
        createBgRemoveProvider({
          modelPath: app.isPackaged
            ? path.join(process.resourcesPath, 'models', 'u2netp.onnx')
            : path.join(__dirname, '..', 'models', 'u2netp.onnx'),
        }),
      );
    }
  }
  if (setup) {
    const { createUpscaleProvider } = await import('@nesty/pipelines');
    if (enabledIds.includes('upscale_2x')) providers.push(createUpscaleProvider({ resolver: setup.resolver, scale: 2 }));
    if (enabledIds.includes('upscale_4x')) providers.push(createUpscaleProvider({ resolver: setup.resolver, scale: 4 }));
  }
  return providers;
}

function detectHardware(name: string, slots: number): HardwareManifest {
  const cpus = os.cpus();
  return {
    nest_name: name,
    os: `${os.platform()} ${os.release()}, ${os.arch()}`,
    cpu: { model: cpus[0]?.model.trim() ?? 'unknown', cores: cpus.length },
    gpu: { present: false, model: null, vram_gb: null },
    ram_gb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    max_concurrent_tasks: slots,
    availability: { always: true },
  };
}

function appendLog(entry: LogEntry): void {
  logs = [...logs.slice(-(LOG_LIMIT - 1)), entry];
}

/**
 * GET hub REST bằng nest token — nguồn URL luôn là config.hubUrl (ws→http
 * swap), không bao giờ hardcode host. Throw NestApiError để caller map
 * {ok:false, error}.
 */
class NestApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function nestApiGet(path: string, token: string): Promise<unknown> {
  const hubHttp = config.hubUrl.replace(/^ws/i, 'http');
  const url = new URL(path, new URL('/', hubHttp).toString()).toString();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401 || response.status === 403) {
    // Fail-closed: session/API key không vào kênh nest — hub từ chối, token
    // hết hạn/revoke hay sai scope đều về cùng một thông báo.
    throw new NestApiError(response.status, 'The hub rejected this nest token — reconnect to refresh it.');
  }
  if (!response.ok) {
    throw new NestApiError(response.status, `Hub returned HTTP ${response.status}.`);
  }
  return response.json();
}

function nestApiError(err: unknown, query: 'earnings' | 'jobs'): string {
  if (err instanceof NestApiError) return `${err.message} (${query})`;
  return err instanceof Error ? err.message : 'Network error';
}

async function startClient(token: string): Promise<void> {
  const previous = client;
  client = null;
  if (previous) await previous.stop();
  logs = [];
  notice = null;
  // Credits earned tính theo phiên kết nối (#47) — reset khi vào lại.
  credits = { tasksAccepted: 0, creditsEarned: 0, updatedAt: null };
  countedTaskIds.clear();

  const slots = Math.max(1, Math.round(config.slots));
  const providers = await buildProviders(config.enabledProviders);
  const next = new NestClient({
    hubUrl: config.hubUrl,
    token,
    name: config.name,
    hardware: detectHardware(config.name, slots),
    providers,
    workDir: workDir(),
    maxConcurrentTasks: slots,
    // Wire thật của flocky-hub (D1 #44) — mặc định 'envelope' chỉ dùng cho mock hub.
    wireFormat: 'hub-flat',
  });
  client = next;

  next.on('log', (entry) => {
    appendLog(entry);
    snapshot = next.snapshot();
    pushState();
  });
  next.on('state', () => {
    snapshot = next.snapshot();
    pushState();
  });
  next.on('task', (task: TaskSnapshot) => {
    // N2 (#53): hub emit settled trùng (transition + task_sync) — chỉ đếm
    // task_id lần đầu gặp, nếu không credits bị nhân đôi.
    // N1 (#53): rewardCredits giờ đi trong TaskSnapshot (nest-client forward
    // nguyên payload settled) — creditsEarned là số credits thật.
    if (
      task.phase === 'settled' &&
      task.outcome === 'accepted' &&
      !countedTaskIds.has(task.taskId)
    ) {
      countedTaskIds.add(task.taskId);
      const reward = task.rewardCredits;
      credits = {
        tasksAccepted: credits.tasksAccepted + 1,
        creditsEarned: credits.creditsEarned + (typeof reward === 'number' ? reward : 0),
        updatedAt: Date.now(),
      };
    }
    snapshot = next.snapshot();
    pushState();
  });
  next.on('capabilities', () => {
    snapshot = next.snapshot();
    pushState();
  });

  snapshot = next.snapshot();
  next.start();
  pushState();
}

function registerIpc(): void {
  ipcMain.handle('nesty:get-state', () => buildState());

  ipcMain.handle('nesty:connect', async (_event, request: ConnectRequest) => {
    const hubUrl = request.hubUrl.trim();
    if (!/^wss?:\/\//i.test(hubUrl)) {
      throw new Error('Hub address must start with ws:// or wss://');
    }
    const name = request.name.trim();
    if (!name) throw new Error('Nest name must not be empty');
    const token = request.token?.trim() || decryptToken(config.tokenEnc);
    if (!token) throw new Error('A Nest token (fkn_…) is required for the first connection');
    const enabledProviders = request.enabledProviders.filter((id) =>
      PROVIDER_CATALOG.some((provider) => provider.id === id && provider.implemented),
    );
    if (enabledProviders.length === 0) {
      throw new Error('Pick at least one capability to expose');
    }

    const encrypted = encryptToken(token);
    config = {
      hubUrl,
      name,
      slots: Math.min(8, Math.max(1, Math.round(request.slots) || 1)),
      enabledProviders,
      tokenEnc: encrypted,
    };
    saveConfig();
    await startClient(token);
    // N3 (#53): đặt notice SAU await — startClient() reset notice=null lúc
    // mở đầu, đặt trước await thì cảnh báo fail-closed bị xoá ngay lập tức.
    notice = encrypted
      ? null
      : 'No keychain/secret service on this machine — the Nest token is kept in memory only and you must reconnect after restarting the app.';
    pushState();
  });

  /**
   * Provision nest từ API key (onboarding — UI do Leo làm ở renderer):
   * API key fk_ (scope nest:provision) → POST /nest/register → device token fkn_.
   * Device token KHÔNG log; renderer chỉ nhận qua return value này.
   */
  ipcMain.handle(
    'nesty:provision',
    async (_event, request: ProvisionRequest): Promise<ProvisionResult> => {
      const apiKey = request.apiKey.trim();
      const name = request.name.trim();
      const hubUrl = (request.hubUrl ?? config.hubUrl).trim() || config.hubUrl;
      if (!/^fk_/i.test(apiKey)) throw new Error('API key must start with fk_');
      if (!name) throw new Error('Nest name must not be empty');
      const hubHttp = hubUrl.replace(/^ws/i, 'http');
      const providers = await buildProviders(config.enabledProviders);
      return provisionNest({
        hubHttpUrl: new URL('/', hubHttp).toString(),
        apiKey,
        name,
        hardware: detectHardware(name, config.slots),
        providers,
      });
    },
  );

  ipcMain.handle('nesty:disconnect', async () => {
    const current = client;
    client = null;
    if (current) {
      await current.stop();
      snapshot = current.snapshot();
      appendLog({
        at: Date.now(),
        level: 'info',
        event: 'stopped',
        message: 'Disconnected and sent bye to the hub',
      });
    }
    pushState();
  });

  ipcMain.handle('nesty:set-provider', async (_event, id: string, enabled: boolean) => {
    const info = PROVIDER_CATALOG.find((provider) => provider.id === id);
    if (!info?.implemented) return;
    const set = new Set(config.enabledProviders);
    if (enabled) set.add(id);
    else set.delete(id);
    config = { ...config, enabledProviders: [...set] };
    saveConfig();
    if (client) {
      client.updateProviders(await buildProviders(config.enabledProviders));
      snapshot = client.snapshot();
    }
    pushState();
  });

  /**
   * Earnings (doc 11 §9.4): GET /nests/me/earnings bằng nest token fkn_
   * (scope nest:earnings) — cùng nguồn dữ liệu ledger của hub. Lỗi trả
   * {ok:false, error} — renderer hiển thị empty/fail state, không crash.
   */
  ipcMain.handle('nesty:get-earnings', async (): Promise<EarningsResult> => {
    const token = decryptToken(config.tokenEnc);
    if (!token) {
      return { ok: false, report: null, error: 'Not connected — connect a nest first to see earnings.' };
    }
    try {
      const report = (await nestApiGet('/nests/me/earnings', token)) as EarningsReport;
      return { ok: true, report, error: null };
    } catch (err) {
      return { ok: false, report: null, error: nestApiError(err, 'earnings') };
    }
  });

  /**
   * Job history (AC14 — gap của PR #4): GET /nests/me/jobs bằng nest token
   * fkn_ (scope nest:earnings, read-only union với earnings). Cursor
   * pagination: `cursor` null → trang đầu, trang trả `next_cursor` (last
   * task id) hoặc null khi hết. Session/API key → 403 fail-closed ở hub —
   * chỉ device token fkn_ được đọc.
   */
  ipcMain.handle('nesty:get-jobs', async (_event, cursor: string | null): Promise<JobsResult> => {
    const token = decryptToken(config.tokenEnc);
    if (!token) {
      return { ok: false, page: null, error: 'Not connected — connect a nest first to see job history.' };
    }
    const path = cursor
      ? `/nests/me/jobs?cursor=${encodeURIComponent(cursor)}`
      : '/nests/me/jobs';
    try {
      const page = (await nestApiGet(path, token)) as JobsPage;
      return { ok: true, page, error: null };
    } catch (err) {
      return { ok: false, page: null, error: nestApiError(err, 'jobs') };
    }
  });

  ipcMain.handle('nesty:get-version', () => app.getVersion());
  ipcMain.handle('nesty:get-theme', () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'));
}

/**
 * System tray (#47): chấm amber, tooltip = trạng thái kết nối + số task
 * đang chạy; click mở cửa sổ. Icon nhúng data URL — không đụng assets.
 */
function createTray(): void {
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  tray = new Tray(icon);
  tray.on('click', () => {
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });
  updateTray();
}

function updateTray(): void {
  if (!tray) return;
  const state = snapshot?.state ?? 'idle';
  const label =
    state === 'online'
      ? 'connected'
      : state === 'reconnecting'
        ? 'reconnecting'
        : state === 'stopped'
          ? 'disconnected'
          : state === 'idle'
            ? 'awaiting setup'
            : 'connecting';
  const busy = snapshot?.activeTasks.filter(
    (task) => task.phase !== 'settled' && task.phase !== 'aborted' && task.phase !== 'idle',
  ).length ?? 0;
  tray.setToolTip(`Nesty — ${label} · ${busy} task(s) running`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Nesty', click: () => win?.show() },
      { type: 'separator' },
      { label: `${label} · ${busy} task(s) running`, enabled: false },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]),
  );
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 980,
    minHeight: 720,
    title: 'Nesty',
    backgroundColor: '#e8e9e2',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Flight Deck theming (brand kit v2 #60): themeSource stays on "system";
  // the renderer mirrors nativeTheme via the nesty:theme push — html
  // [data-theme] is the single switch for the token layers.
  nativeTheme.themeSource = 'system';
  const pushTheme = () => {
    win?.webContents.send('nesty:theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
  };
  win.once('ready-to-show', () => {
    win?.show();
    pushTheme();
  });
  nativeTheme.on('updated', pushTheme);
  // Đóng cửa sổ = thu về tray (tray vẫn giữ trạng thái kết nối); thoát hẳn
  // qua menu tray hoặc Cmd/Ctrl+Q (before-quit đặt quitting).
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win?.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });

  const devUrl = process.env.NESTY_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../dist/renderer/index.html'));
  }
}

app.whenReady().then(() => {
  loadConfig();
  registerIpc();
  createWindow();
  createTray();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  const current = client;
  client = null;
  if (current) void current.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
