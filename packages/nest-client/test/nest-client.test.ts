import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NestClient,
  createMockProvider,
  sha256Hex,
  type ClientSnapshot,
  type ConnectionState,
  type LogEntry,
  type NestClientOptions,
  type TaskSnapshot,
} from '../src/index.js';
import { MockHub } from './mock-hub.js';

const sha256Of = (text: string) => sha256Hex(new TextEncoder().encode(text));
const ZERO_SHA = '0'.repeat(64);

// Margin 30s (was 4s): the CI/dev host's 4 cores can be busy (staging runs
// alongside) — only the wait is widened, the condition is NOT changed (the
// contract test is unchanged; the dedicated deadline-abort test still pins
// the contract with exec_deadline_ms 40ms).
async function waitUntil(predicate: () => boolean, timeoutMs = 30_000, label = 'condition'): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Hết giờ chờ ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let hub: MockHub;
let tmpDir: string;
let client: NestClient | null = null;
let states: ConnectionState[];
let tasks: TaskSnapshot[];
let logs: LogEntry[];

function makeClient(overrides: Partial<NestClientOptions> & { latencyMs?: number } = {}): NestClient {
  const { latencyMs = 10, ...rest } = overrides;
  const created = new NestClient({
    hubUrl: hub.wsUrl,
    token: 'fkn_test_token',
    name: 'Nest-Test',
    hardware: {
      nest_name: 'Nest-Test',
      os: 'linux x86_64',
      cpu: { model: 'Test CPU', cores: 4 },
      gpu: { present: false },
      ram_gb: 8,
      max_concurrent_tasks: 2,
    },
    providers: [createMockProvider({ latencyMs })],
    workDir: tmpDir,
    // Heartbeat margins widened for busy hosts (was 40/160ms): on a 4-core
    // host running staging alongside, ping/pong only needs >160ms delay to
    // cross the threshold → heartbeat_timeout silently drops the connection →
    // reconnect → offers broadcast inside the offline window are skipped
    // silently (state !== 'online') → waitFor bid hangs forever (flake
    // 27-12, Max measured 3/6 runs; base 144557f flakes too). The dedicated
    // heartbeat test overrides { pingIntervalMs: 25, offlineAfterMs: 80 }, so
    // it is unaffected. Prod defaults 20s/60s unchanged.
    pingIntervalMs: 1_000,
    offlineAfterMs: 30_000,
    // Bid TTL 10s (was 500ms): a busy CI/dev 4-core host can take >500ms to
    // process a message → assign lands after the TTL → bid_ttl_expired →
    // assign_ignored → result_ready never arrives (flake 27-12, Max measured
    // 3/6 runs). Prod default 60s unchanged; no test pins this TTL behavior.
    pendingBidTtlMs: 10_000,
    retryBaseDelayMs: 5,
    random: () => 0.5,
    backoff: { baseMs: 15, maxMs: 60, jitter: 0 },
    logger: (entry) => logs.push(entry),
    ...rest,
  });
  created.on('state', (state) => states.push(state));
  created.on('task', (task) => tasks.push(task));
  client = created;
  return created;
}

function phasesOf(taskId: string): string[] {
  return tasks.filter((task) => task.taskId === taskId).map((task) => task.phase);
}

function snap(): ClientSnapshot {
  if (!client) throw new Error('client chưa tạo');
  return client.snapshot();
}

async function goOnline(): Promise<void> {
  client?.start();
  await hub.waitFor('hello');
  await waitUntil(() => client?.state === 'online', 20_000, 'client online');
}

function offerPayload(taskId: string, overrides: Record<string, unknown> = {}) {
  return {
    task_id: taskId,
    capability_id: 'mock.echo',
    contract_version: '1.0',
    title: 'Task test',
    params: { threshold: 0.9 },
    inputs: [
      {
        name: 'photo.png',
        url: hub.fileUrl('in-1'),
        bytes: 11,
        sha256: sha256Of('hello nesty'),
      },
    ],
    bid_deadline_ms: 3000,
    est_output_mb: 0.1,
    ...overrides,
  };
}

beforeEach(async () => {
  hub = new MockHub();
  await hub.start();
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nesty-test-'));
  states = [];
  tasks = [];
  logs = [];
  client = null;
});

afterEach(async () => {
  try {
    await client?.stop();
  } catch {
    // ignore
  }
  client = null;
  await hub.close();
  await rm(tmpDir, { recursive: true, force: true });
});

describe('kết nối & vòng đời (doc 07 §4)', () => {
  it('hello → welcome → ONLINE, gửi ping định kỳ kèm free_slots, stop gửi bye', { timeout: 60_000 }, async () => {
    const c = makeClient({ maxConcurrentTasks: 2 });
    c.start();
    const hello = await hub.waitFor('hello');
    expect(hello.payload.token).toBe('fkn_test_token');
    expect(hello.payload.protocol_version).toBe('1.0');
    expect(hello.payload.hardware_manifest.nest_name).toBe('Nest-Test');
    expect(hello.payload.hardware_manifest.max_concurrent_tasks).toBe(2);
    expect(hello.payload.capability_manifest.capabilities).toEqual([
      {
        capability_id: 'mock.echo',
        contract_version: '1.0',
        tools: [{ name: 'nesty-mock', version: '0.1.0', models: ['echo'] }],
        accepts: { input_max_mb: 25, formats: ['*'] },
      },
    ]);

    await waitUntil(() => c.state === 'online');
    expect(c.sessionId).toBe('s_test');
    expect(states).toEqual(['connecting', 'handshaking', 'online']);

    const ping = await hub.waitFor('ping');
    expect(ping.payload.free_slots).toBe(2);
    // pong được trả tự động → sau vài chu kỳ vẫn ONLINE
    await delay(120);
    expect(c.state).toBe('online');

    await c.stop();
    const bye = await hub.waitFor('bye');
    expect(bye.type).toBe('bye');
    expect(c.state).toBe('stopped');
  });

  it('mất pong quá offlineAfterMs → đóng socket, reconnect và hello lại', { timeout: 60_000 }, async () => {
    hub.autoPong = false;
    const c = makeClient({ pingIntervalMs: 25, offlineAfterMs: 80 });
    await goOnline();
    const secondHello = await hub.waitFor('hello', () => true, 15_000);
    expect(secondHello.type).toBe('hello');
    expect(states).toContain('reconnecting');
    expect(logs.some((l) => l.event === 'heartbeat_timeout')).toBe(true);
  });

  it('hub đóng kết nối → tự reconnect theo backoff', { timeout: 60_000 }, async () => {
    const c = makeClient();
    await goOnline();
    hub.sockets[0]?.close(1011, 'hub_restart');
    const secondHello = await hub.waitFor('hello', () => true, 15_000);
    expect(secondHello.type).toBe('hello');
    await waitUntil(() => c.state === 'online');
    expect(logs.some((l) => l.event === 'disconnected')).toBe(true);
    expect(logs.some((l) => l.event === 'reconnect_scheduled')).toBe(true);
  });

  it('welcome lỗi qua message error → đóng và reconnect', { timeout: 60_000 }, async () => {
    hub.autoWelcome = false;
    const c = makeClient();
    c.start();
    const hello = await hub.waitFor('hello');
    void hello;
    hub.broadcast('error', { code: 'UNAUTHENTICATED', message: 'token sai' });
    const secondHello = await hub.waitFor('hello', () => true, 15_000);
    expect(secondHello.type).toBe('hello');
    expect(c.state).not.toBe('online');
    expect(logs.some((l) => l.event === 'hub_error')).toBe(true);
  });
});

describe('vòng đời task (doc 07 §5–7)', () => {
  it('offer → bid → assign → tải input + verify sha256 → execute → PUT → result_ready → settled → dọn input', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    const c = makeClient({ latencyMs: 15 });
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_001'));
    const bid = await hub.waitFor('bid');
    expect(bid.payload).toMatchObject({
      task_id: 't_001',
      est_wait_ms: 50,
      est_exec_ms: 15,
      model_variant: 'echo',
      slot: 1,
    });

    hub.broadcast('task_assign', {
      task_id: 't_001',
      output_file_id: 'out-001', output_upload_url: hub.fileUrl('out-001'),
      exec_deadline_ms: 15_000,
    });
    const ready = await hub.waitFor('result_ready');
    expect(ready.payload.task_id).toBe('t_001');
    expect(ready.payload.output_file_id).toBe('out-001');
    expect(ready.payload.self_check.passed).toBe(true);
    expect(typeof ready.payload.metrics.exec_ms).toBe('number');
    expect(ready.payload.metrics.model_used).toBe('echo');

    const uploaded = hub.files.get('out-001');
    expect(uploaded).toBeInstanceOf(Uint8Array);
    // Hub không nhận url — nest khai output_file_id + declared_sha256,
    // hub tự hash bytes đã PUT để verify (#44 D5).
    expect(ready.payload.declared_sha256).toBe(sha256Hex(uploaded ?? new Uint8Array()));
    const summary = JSON.parse(new TextDecoder().decode(uploaded)) as {
      echo: boolean;
      task_id: string;
      params: Record<string, unknown>;
      inputs: Array<{ name: string; sha256: string; bytes: number }>;
    };
    expect(summary.echo).toBe(true);
    expect(summary.task_id).toBe('t_001');
    expect(summary.params).toEqual({ threshold: 0.9 });
    expect(summary.inputs).toEqual([
      { name: 'photo.png', sha256: sha256Of('hello nesty'), bytes: 11 },
    ]);

    await waitUntil(() => snap().recentTasks.length === 0 && phasesOf('t_001').includes('submitted'));
    expect(phasesOf('t_001')).toEqual([
      'offered',
      'bidding',
      'downloading',
      'executing',
      'uploading',
      'submitted',
    ]);
    expect(snap().activeTasks.map((t) => t.phase)).toEqual(['submitted']);
    // Chưa settled thì input vẫn còn trong thư mục task
    expect(existsSync(path.join(tmpDir, 't_001'))).toBe(true);

    // #53/N1: reward_credits phải đi tới TaskSnapshot (trước đây bị rớt ở
    // case 'task_settled' → CreditsCard không bao giờ > 0).
    hub.broadcast('task_settled', { task_id: 't_001', outcome: 'accepted', reward_credits: 10 });
    await waitUntil(() => snap().recentTasks[0]?.phase === 'settled' && snap().activeSlots === 0);
    expect(snap().recentTasks[0]).toMatchObject({
      taskId: 't_001',
      phase: 'settled',
      outcome: 'accepted',
      rewardCredits: 10,
    });
    await waitUntil(() => !existsSync(path.join(tmpDir, 't_001')), 2000, 'dọn thư mục task');
  });

  it('bỏ qua offer khi capability không expose / sai contract / input quá lớn', { timeout: 60_000 }, async () => {
    const c = makeClient();
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_unknown', { capability_id: 'bg_remove' }));
    hub.broadcast('task_offer', offerPayload('t_contract', { contract_version: '2.0' }));
    hub.broadcast(
      'task_offer',
      offerPayload('t_big', {
        inputs: [
          {
            name: 'huge.png',
            url: hub.fileUrl('in-big'),
            bytes: 26 * 1024 * 1024,
            sha256: ZERO_SHA,
          },
        ],
      }),
    );
    await waitUntil(() => logs.filter((l) => l.event === 'offer_skipped').length >= 3, 5_000, '3 offers skipped');
    expect(hub.received.filter((m) => m.type === 'bid')).toHaveLength(0);
    const skipReasons = logs
      .filter((l) => l.event === 'offer_skipped')
      .map((l) => l.data?.reason);
    expect(skipReasons).toEqual([
      'capability_not_offered',
      'contract_version_mismatch',
      'input_too_large',
    ]);

    // Offer hợp lệ vẫn được bid bình thường
    hub.broadcast('task_offer', offerPayload('t_ok'));
    const bid = await hub.waitFor('bid');
    expect(bid.payload.task_id).toBe('t_ok');
    expect(c.snapshot().activeSlots).toBe(1);
  });

  it('không bid khi hết slot; task_cancel giải phóng slot và dọn input', { timeout: 60_000 }, async () => {
    const c = makeClient({ maxConcurrentTasks: 1, latencyMs: 400 });
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_1'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_1',
      output_file_id: 'out-1', output_upload_url: hub.fileUrl('out-1'),
      exec_deadline_ms: 15_000,
    });
    await waitUntil(() => phasesOf('t_1').includes('executing'));

    hub.broadcast('task_offer', offerPayload('t_2'));
    await waitUntil(() => logs.some((l) => l.event === 'offer_skipped' && l.data?.task_id === 't_2'), 5_000, 't_2 skipped — no slots');
    expect(hub.received.filter((m) => m.type === 'bid')).toHaveLength(1);

    hub.broadcast('task_cancel', { task_id: 't_1', reason: 'client_cancelled' });
    await waitUntil(() => snap().activeSlots === 0, 2000, 'giải phóng slot');
    expect(snap().recentTasks[0]).toMatchObject({ taskId: 't_1', phase: 'aborted' });
    expect(snap().recentTasks[0]?.error).toContain('client_cancelled');
    await waitUntil(() => !existsSync(path.join(tmpDir, 't_1')));
    await delay(50);
    expect(hub.received.some((m) => m.type === 'result_ready')).toBe(false);
    expect(hub.files.has('out-1')).toBe(false);

    hub.broadcast('task_offer', offerPayload('t_3'));
    const bid = await hub.waitFor('bid', (m) => m.payload.task_id === 't_3');
    expect(bid.payload.slot).toBe(1);
    expect(c.snapshot().activeSlots).toBe(1);
  });

  it('quá exec_deadline_ms → abort, không nộp result_ready', { timeout: 60_000 }, async () => {
    const c = makeClient({ latencyMs: 500 });
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_slow'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_slow',
      output_file_id: 'out-slow', output_upload_url: hub.fileUrl('out-slow'),
      exec_deadline_ms: 40,
    });
    await waitUntil(() => snap().recentTasks[0]?.phase === 'aborted' && snap().activeSlots === 0);
    expect(logs.some((l) => l.event === 'exec_deadline_exceeded')).toBe(true);
    await delay(60);
    expect(hub.received.some((m) => m.type === 'result_ready')).toBe(false);
    expect(hub.files.has('out-slow')).toBe(false);
    expect(c.snapshot().recentTasks[0]?.phase).toBe('aborted');
    // daemon sống: task kế tiếp vẫn chạy bình thường sau deadline abort
    hub.broadcast('task_offer', offerPayload('t_after_deadline'));
    await hub.waitFor('bid', (m) => m.payload.task_id === 't_after_deadline');
    hub.broadcast('task_assign', {
      task_id: 't_after_deadline',
      output_file_id: 'out-after', output_upload_url: hub.fileUrl('out-after'),
      exec_deadline_ms: 15_000,
    });
    await hub.waitFor('result_ready', (m) => m.payload.task_id === 't_after_deadline');
    hub.broadcast('task_settled', { task_id: 't_after_deadline', outcome: 'accepted', reward_credits: 1 });
    await waitUntil(() => snap().recentTasks[0]?.taskId === 't_after_deadline' && snap().recentTasks[0]?.phase === 'settled');
    expect(hub.files.has('out-after')).toBe(true);
  });

  it('provider rejectsOffer → SKIP offer ngay lúc nhận (không bid), không tạo task record', { timeout: 60_000 }, async () => {
    // Finding (2) wave nest-upgrade 27/12: task ước vượt exec budget phải bị
    // REJECT ngay khi nhận thay vì nhận rồi cancel-refund giữa chừng.
    const provider = {
      ...createMockProvider({ latencyMs: 5 }),
      rejectsOffer: ({ offer }: { offer: { inputs: { bytes: number }[] } }): string | null =>
        (offer.inputs[0]?.bytes ?? 0) > 1000
          ? 'exec_budget_exceeded: estimated exec 388s exceeds usable budget 240s of 300s for upscale_2x'
          : null,
    };
    const c = makeClient({ providers: [provider], latencyMs: 5 });
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    await goOnline();

    hub.broadcast(
      'task_offer',
      offerPayload('t_over_budget', {
        inputs: [
          { name: 'big.png', url: hub.fileUrl('in-1'), bytes: 5_000_000, sha256: sha256Of('hello nesty') },
        ],
      }),
    );
    await waitUntil(() => logs.some((l) => l.event === 'offer_skipped' && l.data?.task_id === 't_over_budget'), 5_000, 'over-budget offer rejected');
    // KHÔNG bid — REJECT ngay khi nhận
    expect(hub.received.some((m) => m.type === 'bid' && m.payload.task_id === 't_over_budget')).toBe(false);
    const skip = logs.find((l) => l.event === 'offer_skipped' && l.data?.task_id === 't_over_budget');
    expect(skip?.data?.reason).toContain('exec_budget_exceeded');
    // không tạo task record (activeSlots = 0)
    expect(c.snapshot().activeSlots).toBe(0);

    // daemon vẫn sống: offer trong ngân sách kế tiếp vẫn được bid bình thường
    hub.broadcast(
      'task_offer',
      offerPayload('t_within_budget', {
        inputs: [
          { name: 'small.png', url: hub.fileUrl('in-1'), bytes: 11, sha256: sha256Of('hello nesty') },
        ],
      }),
    );
    await hub.waitFor('bid', (m) => m.payload.task_id === 't_within_budget');
  });

  it('INPUT_CORRUPT (sha256 không khớp) → abort, không upload', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    const c = makeClient();
    await goOnline();

    hub.broadcast(
      'task_offer',
      offerPayload('t_corrupt', {
        inputs: [
          { name: 'photo.png', url: hub.fileUrl('in-1'), bytes: 11, sha256: ZERO_SHA },
        ],
      }),
    );
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_corrupt',
      output_file_id: 'out-corrupt', output_upload_url: hub.fileUrl('out-corrupt'),
      exec_deadline_ms: 15_000,
    });
    await waitUntil(() => snap().recentTasks[0]?.phase === 'aborted' && snap().activeSlots === 0);
    expect(snap().recentTasks[0]?.error).toContain('INPUT_CORRUPT');
    expect(hub.putAttempts).toBe(0);
    expect(hub.received.some((m) => m.type === 'result_ready')).toBe(false);
    expect(c.snapshot().recentTasks[0]?.phase).toBe('aborted');
  });

  it('PUT lỗi mạng → retry tối đa 3 lần rồi mới bỏ cuộc', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    hub.failPutTimes = 2;
    makeClient();
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_retry'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_retry',
      output_file_id: 'out-retry', output_upload_url: hub.fileUrl('out-retry'),
      exec_deadline_ms: 15_000,
    });
    const ready = await hub.waitFor('result_ready');
    expect(ready.payload.task_id).toBe('t_retry');
    expect(hub.putAttempts).toBe(3);
    expect(hub.files.has('out-retry')).toBe(true);
  });

  it('PUT lỗi cả 3 lần → aborted, không gửi result_ready', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    hub.failPutTimes = 99;
    const c = makeClient();
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_fail'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_fail',
      output_file_id: 'out-fail', output_upload_url: hub.fileUrl('out-fail'),
      exec_deadline_ms: 15_000,
    });
    await waitUntil(() => snap().recentTasks[0]?.phase === 'aborted' && snap().activeSlots === 0);
    expect(hub.putAttempts).toBe(3);
    expect(snap().recentTasks[0]?.error).toContain('upload_failed');
    expect(hub.received.some((m) => m.type === 'result_ready')).toBe(false);
    expect(c.snapshot().activeSlots).toBe(0);
  });

  it('PUT bị 4xx (trừ 408/429) → không retry, aborted ngay', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    hub.failPutTimes = 99;
    hub.failPutStatus = 403;
    const c = makeClient();
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_forbidden'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_forbidden',
      output_file_id: 'out-forbidden', output_upload_url: hub.fileUrl('out-forbidden'),
      exec_deadline_ms: 15_000,
    });
    await waitUntil(() => snap().recentTasks[0]?.phase === 'aborted' && snap().activeSlots === 0);
    expect(hub.putAttempts).toBe(1);
    expect(snap().recentTasks[0]?.error).toContain('HTTP 403');
    expect(hub.received.some((m) => m.type === 'result_ready')).toBe(false);
    expect(c.snapshot().activeSlots).toBe(0);
  });

  it('reconnect sau khi đã nộp kết quả: task_sync báo hủy → dọn input & giải phóng slot', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    makeClient();
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_sync'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_sync',
      output_file_id: 'out-sync', output_upload_url: hub.fileUrl('out-sync'),
      exec_deadline_ms: 15_000,
    });
    await hub.waitFor('result_ready');
    await waitUntil(() => phasesOf('t_sync').includes('submitted'));

    hub.sockets[0]?.close(1011, 'hub_restart');
    await hub.waitFor('hello', () => true, 15_000);
    await waitUntil(() => snap().state === 'online');
    hub.broadcast('task_sync', { tasks: [{ task_id: 't_sync', status: 'cancelled' }] });
    await waitUntil(() => snap().recentTasks[0]?.phase === 'aborted' && snap().activeSlots === 0);
    expect(snap().recentTasks[0]?.error).toContain('task_sync');
    await waitUntil(() => !existsSync(path.join(tmpDir, 't_sync')));
  });

  it('task_sync giữ task còn active', { timeout: 60_000 }, async () => {
    hub.files.set('in-1', new TextEncoder().encode('hello nesty'));
    makeClient({ latencyMs: 80 });
    await goOnline();

    hub.broadcast('task_offer', offerPayload('t_keep'));
    await hub.waitFor('bid');
    hub.broadcast('task_assign', {
      task_id: 't_keep',
      output_file_id: 'out-keep', output_upload_url: hub.fileUrl('out-keep'),
      exec_deadline_ms: 15_000,
    });
    hub.broadcast('task_sync', { tasks: [{ task_id: 't_keep', status: 'active' }] });
    const ready = await hub.waitFor('result_ready');
    expect(ready.payload.task_id).toBe('t_keep');
  });

  it('capability_sync yêu cầu contract mới → tự rời capability và gửi capability_update', { timeout: 60_000 }, async () => {
    makeClient();
    await goOnline();
    hub.broadcast('capability_sync', {
      catalog: [{ capability_id: 'mock.echo', contract_version: '2.0' }],
    });
    const update = await hub.waitFor('capability_update');
    expect(update.payload.capability_manifest.capabilities).toEqual([]);
    expect(snap().capabilities).toEqual([]);
  });

  it('message sai protocol bị từ chối nhưng kết nối vẫn sống', { timeout: 60_000 }, async () => {
    const c = makeClient();
    await goOnline();
    hub.sockets[0]?.send('{"type":"khong_ton_tai","v":1,"msg_id":"m_x","ts":"2026-12-13T10:00:00Z","payload":{}}');
    hub.sockets[0]?.send('không phải json');
    await waitUntil(() => logs.filter((l) => l.event === 'message_rejected').length === 2);
    expect(c.state).toBe('online');
  });
});
