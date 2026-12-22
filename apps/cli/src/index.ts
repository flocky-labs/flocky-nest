#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  NestClient,
  provisionNest,
  createMockProvider,
  type CapabilityProvider,
  type LogEntry,
} from '@nesty/nest-client';
import { detectHardware } from './hardware.js';

const VERSION = '0.1.0';

const HELP = `nesty ${VERSION} — Nest daemon trên máy client (Nest Protocol, doc 07)

Cách dùng:
  nesty provision --hub-http <url> --api-key <fk_...> [tuỳ chọn]
  nesty run --token <fkn_...> [tuỳ chọn]

Tuỳ chọn cho "provision" (đổi API key fk_ scope nest:provision lấy device token fkn_):
  --hub-http <url>   HTTP endpoint của flocky-hub (env NESTY_HUB_HTTP_URL, mặc định http://127.0.0.1:8080)
  --api-key <key>    API key fk_… (env NESTY_API_KEY) — bắt buộc
  --name <name>      Tên Nest (mặc định hostname)
  --provider <id>    Capability khai báo, lặp lại được (mặc định mock.echo)

Tuỳ chọn cho "run":
  --hub <url>        WSS endpoint của flocky-hub (env NESTY_HUB_URL, mặc định ws://127.0.0.1:8080/nest/ws)
  --token <token>    Nest Token fkn_… (env NESTY_TOKEN) — bắt buộc
  --name <name>      Tên Nest (env NESTY_NEST_NAME, mặc định hostname)
  --workdir <dir>    Thư mục input tạm, xoá sau mỗi task (env NESTY_WORK_DIR, mặc định ~/.nesty/work)
  --slots <n>        Số slot thực thi song song (env NESTY_MAX_SLOTS, mặc định 1)
  --provider <id>    Capability expose, lặp lại được (mock.echo | mock.bg_remove | bg_remove — mặc định mock.echo)
  --model <path>     Model .onnx cho bg_remove (env NESTY_BG_REMOVE_MODEL, mặc định u2netp bundle)
  --wire <format>    envelope (doc 07 v2) | hub-flat (wire thật flocky-hub, #44) — mặc định hub-flat

Khác:
  nesty --version | --help
`;

function printLog(entry: LogEntry): void {
  const time = new Date(entry.at).toLocaleTimeString('vi-VN', { hour12: false });
  const detail = entry.message ? ` — ${entry.message}` : '';
  console.log(`[${time}] ${entry.level.toUpperCase().padEnd(5)} ${entry.event}${detail}`);
}

async function createProviders(ids: string[], modelPath?: string): Promise<CapabilityProvider[]> {
  return Promise.all(
    ids.map(async (id) => {
      if (id === 'mock.echo') return createMockProvider();
      // Mock driver cho capability THẬT trong catalog hub (bg_remove 10/10) —
      // chỉ để dev/E2E #44: chạy trọn vòng đời credit khi chưa có runner thật (P4).
      if (id === 'mock.bg_remove') return createMockProvider({ capabilityId: 'bg_remove' });
      // Runner thật #46 (NESTY-AC3): u2netp qua @onnxruntime-node, worker_threads.
      // Import động — không nạp native runtime khi chỉ chạy mock.
      if (id === 'bg_remove') {
        const { createBgRemoveProvider } = await import('@nesty/bg-remove');
        return createBgRemoveProvider(modelPath ? { modelPath } : {});
      }
      throw new Error(`Provider "${id}" chưa có trong Nesty (hiện hỗ trợ: mock.echo, mock.bg_remove, bg_remove)`);
    }),
  );
}

async function provision(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'hub-http': { type: 'string' },
      'api-key': { type: 'string' },
      name: { type: 'string' },
      provider: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const hubHttpUrl = values['hub-http'] ?? process.env.NESTY_HUB_HTTP_URL ?? 'http://127.0.0.1:8080';
  const apiKey = values['api-key'] ?? process.env.NESTY_API_KEY;
  if (!apiKey) {
    console.error('Thiếu API key — truyền --api-key <fk_...> hoặc đặt NESTY_API_KEY.');
    return 2;
  }
  const name = values.name ?? process.env.NESTY_NEST_NAME ?? `Nest-${os.hostname()}`;
  const providerIds = (values.provider ?? process.env.NESTY_PROVIDERS?.split(',') ?? ['mock.echo'])
    .map((id) => id.trim())
    .filter(Boolean);
  const providers = await createProviders(providerIds);
  const result = await provisionNest({
    hubHttpUrl,
    apiKey,
    name,
    hardware: detectHardware(name, 1),
    providers,
  });
  console.log(`Đã đăng ký nest ${result.nest_id}`);
  console.log(`NESTY_TOKEN=${result.device_token}`);
  console.log('Lưu token an toàn (không đưa vào log/share) rồi chạy: nesty run --token <fkn_…>');
  return 0;
}

async function run(argv: string[]): Promise<number> {
  const verb = argv.find((arg) => !arg.startsWith('-'));
  if (verb === 'provision') return provision(argv.filter((arg) => arg !== 'provision'));

  const { values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      hub: { type: 'string' },
      token: { type: 'string' },
      name: { type: 'string' },
      workdir: { type: 'string' },
      slots: { type: 'string' },
      provider: { type: 'string', multiple: true },
      wire: { type: 'string' },
      model: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });

  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  const wire = values.wire ?? process.env.NESTY_WIRE ?? 'hub-flat';
  if (wire !== 'envelope' && wire !== 'hub-flat') {
    console.error(`--wire phải là "envelope" hoặc "hub-flat" (nhận: "${wire}")`);
    return 2;
  }
  if (values.help || argv.length === 0) {
    console.log(HELP);
    return 0;
  }
  const command = argv.find((arg) => !arg.startsWith('-'));
  if (command !== 'run') {
    console.error(`Lệnh không hỗ trợ: "${command ?? ''}". Xem "nesty --help".`);
    return 2;
  }

  const hubUrl = values.hub ?? process.env.NESTY_HUB_URL ?? 'ws://127.0.0.1:8080/nest/ws';
  const token = values.token ?? process.env.NESTY_TOKEN;
  if (!token) {
    console.error('Thiếu Nest Token — truyền --token <fkn_...> hoặc đặt NESTY_TOKEN.');
    return 2;
  }
  const name = values.name ?? process.env.NESTY_NEST_NAME ?? `Nest-${os.hostname()}`;
  const workDir = path.resolve(
    values.workdir ?? process.env.NESTY_WORK_DIR ?? path.join(os.homedir(), '.nesty', 'work'),
  );
  mkdirSync(workDir, { recursive: true });
  const slots = Math.max(1, Number.parseInt(values.slots ?? process.env.NESTY_MAX_SLOTS ?? '1', 10) || 1);
  const providerIds = (values.provider ?? (process.env.NESTY_PROVIDERS?.split(',') ?? ['mock.echo']))
    .map((id) => id.trim())
    .filter(Boolean);

  const providers = await createProviders(
    providerIds,
    values.model ?? process.env.NESTY_BG_REMOVE_MODEL,
  );
  const client = new NestClient({
    hubUrl,
    token,
    name,
    hardware: detectHardware(name, slots),
    providers,
    workDir,
    maxConcurrentTasks: slots,
    wireFormat: wire,
    logger: printLog,
  });

  client.on('state', (state) => {
    if (state === 'online' || state === 'reconnecting') {
      const snap = client.snapshot();
      console.log(
        `→ ${state}: hub=${snap.hubUrl} nest=${snap.name} session=${snap.sessionId ?? '-'} slots=${snap.activeSlots}/${snap.maxConcurrentTasks}`,
      );
    }
  });
  client.on('log', (entry) => {
    // log đã được logger() in ra; giữ chỗ cho tích hợp UI sau này
    void entry;
  });

  console.log(`Nesty ${VERSION} — ${name} kết nối ${hubUrl} (wire: ${wire})`);
  console.log(`Capabilities: ${providerIds.join(', ')} · workdir: ${workDir}`);
  client.start();

  return await new Promise<number>((resolve) => {
    let stopping = false;
    const shutdown = (signal: string) => {
      if (stopping) return;
      stopping = true;
      console.log(`Nhận ${signal}, gửi bye và đóng kết nối…`);
      void client.stop().finally(() => resolve(0));
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  });
}

run(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
