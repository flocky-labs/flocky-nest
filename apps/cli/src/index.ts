#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  NestClient,
  createMockProvider,
  type CapabilityProvider,
  type LogEntry,
} from '@nesty/nest-client';
import { detectHardware } from './hardware.js';

const VERSION = '0.1.0';

const HELP = `nesty ${VERSION} — Nest daemon trên máy client (Nest Protocol, doc 07)

Cách dùng:
  nesty run --token <fkn_...> [tuỳ chọn]

Tuỳ chọn cho "run":
  --hub <url>        WSS endpoint của flocky-hub (env NESTY_HUB_URL, mặc định ws://127.0.0.1:8080/nest/ws)
  --token <token>    Nest Token fkn_… (env NESTY_TOKEN) — bắt buộc
  --name <name>      Tên Nest (env NESTY_NEST_NAME, mặc định hostname)
  --workdir <dir>    Thư mục input tạm, xoá sau mỗi task (env NESTY_WORK_DIR, mặc định ~/.nesty/work)
  --slots <n>        Số slot thực thi song song (env NESTY_MAX_SLOTS, mặc định 1)
  --provider <id>    Capability expose, lặp lại được (mặc định mock.echo — chỉ để dev)

Khác:
  nesty --version | --help
`;

function printLog(entry: LogEntry): void {
  const time = new Date(entry.at).toLocaleTimeString('vi-VN', { hour12: false });
  const detail = entry.message ? ` — ${entry.message}` : '';
  console.log(`[${time}] ${entry.level.toUpperCase().padEnd(5)} ${entry.event}${detail}`);
}

function createProviders(ids: string[]): CapabilityProvider[] {
  return ids.map((id) => {
    if (id === 'mock.echo') return createMockProvider();
    throw new Error(`Provider "${id}" chưa có trong Nesty (hiện hỗ trợ: mock.echo)`);
  });
}

async function run(argv: string[]): Promise<number> {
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
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });

  if (values.version) {
    console.log(VERSION);
    return 0;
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

  const providers = createProviders(providerIds);
  const client = new NestClient({
    hubUrl,
    token,
    name,
    hardware: detectHardware(name, slots),
    providers,
    workDir,
    maxConcurrentTasks: slots,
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

  console.log(`Nesty ${VERSION} — ${name} kết nối ${hubUrl}`);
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
