import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockProvider, provisionNest, RestNestClient } from '../src/index.js';
import type { FetchLike, LogEntry } from '../src/index.js';

interface RecordedRequest {
  method: string;
  url: string;
  authorization?: string;
  body?: unknown;
}

/** Hub REST giả — đúng shape response của flocky-hub @ b2e93b6. */
function fakeHubFetch(): {
  fetch: FetchLike;
  requests: RecordedRequest[];
  setOffers: (offers: unknown[]) => void;
  setBidResponse: (status: number, body: unknown) => void;
  files: Map<string, Uint8Array>;
} {
  const requests: RecordedRequest[] = [];
  const files = new Map<string, Uint8Array>();
  let offers: unknown[] = [];
  let bidStatus = 200;
  let bidBody: unknown = {
    task_id: 't_rest',
    output_file_id: 'f_out',
    output_upload_url: 'http://hub.test/hub/files/f_out?method=PUT&sig=x',
    exec_deadline_ms: 60_000,
  };
  const fetch: FetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    if (method !== 'PUT') requests.push({ method, url, authorization: headers.authorization, body });

    const respond = (status: number, json: unknown) =>
      new Response(
        status === 204 || json === null ? null : JSON.stringify(json),
        {
          status,
          headers: { 'content-type': 'application/json' },
        },
      );

    if (method === 'PUT') {
      const id = url.split('/').pop()?.split('?')[0] ?? '';
      files.set(id, init?.body instanceof Uint8Array ? init.body : new Uint8Array());
      return new Response('ok', { status: 200 });
    }
    if (url.endsWith('/nest/register')) {
      return respond(201, { nest_id: 'n_123', device_token: 'fkn_dev_n_123' });
    }
    if (url.endsWith('/nest/heartbeat')) {
      return respond(204, null);
    }
    if (url.endsWith('/nest/tasks/available')) {
      return respond(200, { offers });
    }
    if (url.includes('/bid')) {
      // Hub thật: offer được assign thì rời khỏi /available (nếu bid thắng).
      if (bidStatus === 200) offers = [];
      return respond(bidStatus, bidBody);
    }
    if (url.includes('/result')) {
      return respond(204, null);
    }
    return respond(404, { error: { code: 'NOT_FOUND', message: 'chợt' } });
  };
  return {
    fetch,
    requests,
    files,
    setOffers: (list) => {
      offers = list;
    },
    setBidResponse: (status, body) => {
      bidStatus = status;
      bidBody = body;
    },
  };
}

describe('provisionNest', () => {
  let tmpDir = '';

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nesty-rest-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('POST /nest/register với Bearer API key, trả nest_id + device_token', async () => {
    const hub = fakeHubFetch();
    const result = await provisionNest({
      hubHttpUrl: 'http://hub.test',
      apiKey: 'fk_provision',
      name: 'Nest-Rest',
      hardware: {
        nest_name: 'Nest-Rest',
        os: 'linux',
        cpu: { model: 'T', cores: 2 },
        gpu: { present: false },
        ram_gb: 4,
        max_concurrent_tasks: 1,
      },
      providers: [createMockProvider()],
      fetch: hub.fetch,
    });
    expect(result).toEqual({ nest_id: 'n_123', device_token: 'fkn_dev_n_123' });
    const req = hub.requests.find((r) => r.url.endsWith('/nest/register'));
    expect(req?.authorization).toBe('Bearer fk_provision');
    expect(req?.body).toMatchObject({
      name: 'Nest-Rest',
      capabilities: [{ capability_id: 'mock.echo', contract_version: '1.0', input_max_mb: 25 }],
    });
  });

  it('hub lỗi 403 → ném lỗi có mã', async () => {
    const hub = fakeHubFetch();
    hub.setOffers([]);
    await expect(
      provisionNest({
        hubHttpUrl: 'http://hub.test',
        apiKey: 'fk_khong_du',
        name: 'x',
        hardware: {
          nest_name: 'x',
          os: 'linux',
          cpu: { model: 'T', cores: 1 },
          gpu: { present: false },
          ram_gb: 1,
          max_concurrent_tasks: 1,
        },
        providers: [],
        fetch: async () => new Response(JSON.stringify({ error: { code: 'FORBIDDEN' } }), { status: 403 }),
      }),
    ).rejects.toThrow('nest_register_failed');
  });
});

describe('RestNestClient — vòng lặp poll/bid/execute/result', () => {
  let tmpDir = '';

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nesty-rest-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('heartbeat + poll available → bid → PUT output → POST result (D5/D11 qua REST)', async () => {
    const hub = fakeHubFetch();
    const logs: LogEntry[] = [];
    const client = new RestNestClient({
      hubHttpUrl: 'http://hub.test',
      token: 'fkn_dev',
      providers: [createMockProvider({ latencyMs: 5 })],
      workDir: tmpDir,
      pollIntervalMs: 20,
      heartbeatIntervalMs: 3_600_000,
      fetch: hub.fetch,
      logger: (entry) => logs.push(entry),
    });
    hub.setOffers([
      { task_id: 't_rest', capability_id: 'mock.echo', title: 'X', bid_deadline_ms: 3000 },
    ]);
    client.start();
    try {
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      await client.stop();
    }
    const result = hub.requests.find((r) => r.url.includes('/result'));
    expect(result).toBeDefined();
    expect(result?.authorization).toBe('Bearer fkn_dev');
    expect(result?.body).toMatchObject({
      output_file_id: 'f_out',
      declared_sha256: expect.any(String),
      self_check: { pass: true },
    });
    // output đã PUT đúng URL presigned từ bid response
    expect(hub.files.get('f_out')).toBeInstanceOf(Uint8Array);
    expect(logs.some((l) => l.event === 'rest_result_ready')).toBe(true);
    expect(client.activeCount).toBe(0);
  }, 5_000);

  it('bid thua (HTTP 409) → không nộp result, tiếp tục poll', async () => {
    const hub = fakeHubFetch();
    hub.setBidResponse(409, { error: { code: 'CONFLICT', message: 'đã assign nest khác' } });
    const client = new RestNestClient({
      hubHttpUrl: 'http://hub.test',
      token: 'fkn_dev',
      providers: [createMockProvider({ latencyMs: 5 })],
      workDir: tmpDir,
      pollIntervalMs: 20,
      heartbeatIntervalMs: 3_600_000,
      fetch: hub.fetch,
    });
    hub.setOffers([
      { task_id: 't_lost', capability_id: 'mock.echo', title: 'X', bid_deadline_ms: 3000 },
    ]);
    client.start();
    try {
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally {
      await client.stop();
    }
    expect(hub.requests.some((r) => r.url.includes('/result'))).toBe(false);
  }, 5_000);
});
