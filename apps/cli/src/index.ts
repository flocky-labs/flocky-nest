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

const VERSION = '0.2.0';

const HELP = `nesty ${VERSION} — Nest daemon for a client machine (Nest Protocol, doc 07)

Usage:
  nesty provision --hub-http <url> --api-key <fk_...> [options]
  nesty run --token <fkn_...> [options]

Options for "provision" (exchange an fk_ API key, scope nest:provision, for an fkn_ device token):
  --hub-http <url>   flocky-hub HTTP endpoint (env NESTY_HUB_HTTP_URL, default http://127.0.0.1:8080)
  --api-key <key>    fk_… API key (env NESTY_API_KEY) — required
  --name <name>      Nest name (default: hostname)
  --provider <id>    Declared capability, repeatable (default: mock.echo)

Options for "run":
  --hub <url>        flocky-hub WSS endpoint (env NESTY_HUB_URL, default ws://127.0.0.1:8080/nest/ws)
  --token <token>    fkn_… Nest token (env NESTY_TOKEN) — required
  --name <name>      Nest name (env NESTY_NEST_NAME, default: hostname)
  --workdir <dir>    Temporary input folder, wiped after each task (env NESTY_WORK_DIR, default ~/.nesty/work)
  --slots <n>        Number of parallel execution slots (env NESTY_MAX_SLOTS, default 1)
  --provider <id>    Capability to expose, repeatable
                     (mock.echo | mock.bg_remove | bg_remove | pipelines | upscale_2x | upscale_4x — default mock.echo)
  --model <path>     .onnx model for bg_remove (env NESTY_BG_REMOVE_MODEL, default bundled u2netp)
  --wire <format>    envelope (doc 07 v2) | hub-flat (real flocky-hub wire, #44) — default hub-flat
  --fixtures         Use in-repo fixture models for the pipelines workers (dev/E2E — no CDN needed)
  --models-dir <dir> Local dir holding manifest.json + model files (env NESTY_MODELS_DIR)
  --models-cdn <url> CDN base, e.g. https://cdn.nolanle.dev/models (env NESTY_MODELS_CDN) —
                     downloads + sha256-verifies into ~/.nesty/models before load (doc 11 §11)

Capability notes: "pipelines" exposes bg_remove + upscale_2x + upscale_4x from @nesty/pipelines
(sha256-pinned manifest). Do not combine it with "bg_remove" — same capability id, last one wins.

Other:
  nesty --version | --help
`;

function printLog(entry: LogEntry): void {
  const time = new Date(entry.at).toLocaleTimeString('en-US', { hour12: false });
  const detail = entry.message ? ` — ${entry.message}` : '';
  console.log(`[${time}] ${entry.level.toUpperCase().padEnd(5)} ${entry.event}${detail}`);
}

async function fetchManifestText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`models manifest fetch failed: HTTP ${response.status}`);
  return response.text();
}

async function createProviders(
  ids: string[],
  modelPath?: string,
  models?: { dir?: string; cdn?: string },
): Promise<CapabilityProvider[]> {
  const nested = await Promise.all(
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
      // Pipelines workers thật (doc 11 §11, Phase 2): bg_remove ISNet + upscale_2x/4x qua
      // @nesty/pipelines. Nguồn models: --models-cdn > --models-dir > --fixtures (dev/E2E).
      if (id === 'pipelines' || id === 'upscale_2x' || id === 'upscale_4x') {
        const { buildFixtureManifest, createPipelinesProviders, fixtureDir, parseManifest, readManifestFile, ModelResolver } =
          await import('@nesty/pipelines');
        const localDir = models?.dir ? path.resolve(models.dir) : fixtureDir();
        const cdn = models?.cdn?.replace(/\/$/, '');
        const manifest = cdn
          ? parseManifest(await fetchManifestText(`${cdn}/manifest.json`))
          : models?.dir
            ? await readManifestFile(path.join(localDir, 'manifest.json'))
            : await buildFixtureManifest(localDir);
        const resolver = new ModelResolver(cdn ? { manifest, cdnBase: cdn } : { manifest, localDir });
        if (id === 'pipelines') return createPipelinesProviders({ resolver });
        // enable là opt-out (mặc định cả 3) — tắt cá capability còn lại để expose 1 cap.
        return createPipelinesProviders({
          resolver,
          enable: id === 'upscale_2x' ? { bg_remove: false, upscale_4x: false } : { bg_remove: false, upscale_2x: false },
        });
      }
      throw new Error(
        `Provider "${id}" is not available in Nesty (supported: mock.echo, mock.bg_remove, bg_remove, pipelines, upscale_2x, upscale_4x)`,
      );
    }),
  );
  // "pipelines" trả 3 providers (bg_remove + upscale_2x + upscale_4x) — flatten về 1 mảng.
  return nested.flat();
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
      fixtures: { type: 'boolean' },
      'models-dir': { type: 'string' },
      'models-cdn': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const hubHttpUrl = values['hub-http'] ?? process.env.NESTY_HUB_HTTP_URL ?? 'http://127.0.0.1:8080';
  const apiKey = values['api-key'] ?? process.env.NESTY_API_KEY;
  if (!apiKey) {
    console.error('Missing API key — pass --api-key <fk_...> or set NESTY_API_KEY.');
    return 2;
  }
  const name = values.name ?? process.env.NESTY_NEST_NAME ?? `Nest-${os.hostname()}`;
  const providerIds = (values.provider ?? process.env.NESTY_PROVIDERS?.split(',') ?? ['mock.echo'])
    .map((id) => id.trim())
    .filter(Boolean);
  // --fixtures ép dùng fixture models trong repo (dev/E2E), bỏ qua env/dir/cdn.
  const models = values.fixtures
    ? {}
    : { dir: values['models-dir'] ?? process.env.NESTY_MODELS_DIR, cdn: values['models-cdn'] ?? process.env.NESTY_MODELS_CDN };
  const providers = await createProviders(providerIds, undefined, models);
  const result = await provisionNest({
    hubHttpUrl,
    apiKey,
    name,
    hardware: detectHardware(name, 1),
    providers,
  });
  console.log(`Registered nest ${result.nest_id}`);
  console.log(`NESTY_TOKEN=${result.device_token}`);
  console.log('Store the token safely (never log or share it), then run: nesty run --token <fkn_…>');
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
      fixtures: { type: 'boolean' },
      'models-dir': { type: 'string' },
      'models-cdn': { type: 'string' },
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
    console.error(`--wire must be "envelope" or "hub-flat" (got: "${wire}")`);
    return 2;
  }
  if (values.help || argv.length === 0) {
    console.log(HELP);
    return 0;
  }
  const command = argv.find((arg) => !arg.startsWith('-'));
  if (command !== 'run') {
    console.error(`Unsupported command: "${command ?? ''}". See "nesty --help".`);
    return 2;
  }

  const hubUrl = values.hub ?? process.env.NESTY_HUB_URL ?? 'ws://127.0.0.1:8080/nest/ws';
  const token = values.token ?? process.env.NESTY_TOKEN;
  if (!token) {
    console.error('Missing Nest token — pass --token <fkn_...> or set NESTY_TOKEN.');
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
    // --fixtures ép dùng fixture models trong repo (dev/E2E), bỏ qua env/dir/cdn.
    values.fixtures
      ? {}
      : { dir: values['models-dir'] ?? process.env.NESTY_MODELS_DIR, cdn: values['models-cdn'] ?? process.env.NESTY_MODELS_CDN },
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

  console.log(`Nesty ${VERSION} — ${name} connecting to ${hubUrl} (wire: ${wire})`);
  console.log(`Capabilities: ${providerIds.join(', ')} · workdir: ${workDir}`);
  client.start();

  return await new Promise<number>((resolve) => {
    let stopping = false;
    const shutdown = (signal: string) => {
      if (stopping) return;
      stopping = true;
      console.log(`Received ${signal}, sending bye and closing the connection…`);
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
