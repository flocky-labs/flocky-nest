import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NestClient,
  createMockProvider,
  type CapabilityProvider,
  type ClientSnapshot,
  type LogEntry,
} from '@nesty/nest-client';
import type { HardwareManifest } from '@nesty/protocol';
import { PROVIDER_CATALOG } from '../shared/catalog.js';
import type { ConnectRequest, DesktopState, PublicConfig } from '../shared/types.js';

interface StoredConfig {
  hubUrl: string;
  name: string;
  slots: number;
  enabledProviders: string[];
  tokenEnc: string | null;
}

const LOG_LIMIT = 300;
const DEFAULT_CONFIG: StoredConfig = {
  hubUrl: 'ws://127.0.0.1:8080/nest/ws',
  name: `Nest-${os.hostname()}`,
  slots: 2,
  enabledProviders: ['mock.echo'],
  tokenEnc: null,
};

let win: BrowserWindow | null = null;
let client: NestClient | null = null;
let config: StoredConfig = { ...DEFAULT_CONFIG };
let snapshot: ClientSnapshot | null = null;
let logs: LogEntry[] = [];
let notice: string | null = null;

function configPath(): string {
  return path.join(app.getPath('userData'), 'nesty-config.json');
}

function workDir(): string {
  const dir = path.join(app.getPath('userData'), 'work');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function encryptToken(token: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return `safe:${safeStorage.encryptString(token).toString('base64')}`;
  }
  // Máy không có keychain/secret service: vẫn lưu nhưng chỉ che Base64, không mã hoá.
  return `b64:${Buffer.from(token, 'utf8').toString('base64')}`;
}

function decryptToken(enc: string | null): string | undefined {
  if (!enc) return undefined;
  try {
    if (enc.startsWith('safe:') && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(enc.slice(5), 'base64'));
    }
    if (enc.startsWith('b64:')) {
      return Buffer.from(enc.slice(4), 'base64').toString('utf8');
    }
  } catch {
    // keychain đổi / dữ liệu hỏng → coi như chưa có token
  }
  return undefined;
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

function buildState(): DesktopState {
  return {
    config: publicConfig(),
    snapshot,
    logs: [...logs],
    availableProviders: PROVIDER_CATALOG,
    notice,
  };
}

function pushState(): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send('nesty:state', buildState());
  }
}

function buildProviders(enabledIds: string[]): CapabilityProvider[] {
  const providers: CapabilityProvider[] = [];
  if (enabledIds.includes('mock.echo')) providers.push(createMockProvider());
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

async function startClient(token: string): Promise<void> {
  const previous = client;
  client = null;
  if (previous) await previous.stop();
  logs = [];
  notice = null;

  const slots = Math.max(1, Math.round(config.slots));
  const providers = buildProviders(config.enabledProviders);
  const next = new NestClient({
    hubUrl: config.hubUrl,
    token,
    name: config.name,
    hardware: detectHardware(config.name, slots),
    providers,
    workDir: workDir(),
    maxConcurrentTasks: slots,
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
  next.on('task', () => {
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
      throw new Error('Địa chỉ hub phải bắt đầu bằng ws:// hoặc wss://');
    }
    const name = request.name.trim();
    if (!name) throw new Error('Tên Nest không được để trống');
    const token = request.token?.trim() || decryptToken(config.tokenEnc);
    if (!token) throw new Error('Cần Nest Token (fkn_…) cho lần kết nối đầu tiên');
    const enabledProviders = request.enabledProviders.filter((id) =>
      PROVIDER_CATALOG.some((provider) => provider.id === id && provider.implemented),
    );
    if (enabledProviders.length === 0) {
      throw new Error('Chọn ít nhất một capability để expose');
    }

    config = {
      hubUrl,
      name,
      slots: Math.min(8, Math.max(1, Math.round(request.slots) || 1)),
      enabledProviders,
      tokenEnc: encryptToken(token),
    };
    saveConfig();
    await startClient(token);
  });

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
        message: 'Đã ngắt kết nối và gửi bye cho hub',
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
      client.updateProviders(buildProviders(config.enabledProviders));
      snapshot = client.snapshot();
    }
    pushState();
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 980,
    minHeight: 720,
    title: 'Nesty',
    backgroundColor: '#ece5d2',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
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
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  const current = client;
  client = null;
  if (current) void current.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
