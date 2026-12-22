/**
 * Regression suite hub production (#50 AC4) — QC nesty-app.
 *
 * Phạm vi: cancel → refund; double-cancel → 409 (+ refund đúng 1 lần);
 * token sai trên kênh job WSS → close 4401; API key fk_ vào kênh job → close 4403.
 *
 * KHÔNG register user trong suite — IAM rate limit register 3/giờ/IP (#50).
 * Suite DÙNG LẠI 1 user test duy nhất, truyền qua env:
 *
 *   QC50_E2E=1  QC50_USER_JSON=/path/user.json  npx vitest run tests/e2e
 *
 * user.json shape: { owner_key: "fk_…", prov_key: "fk_…", … } (xem tests/README.md).
 * Khi QC50_E2E !== '1' toàn bộ suite SKIP — `npm test` thường không đụng network.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import WebSocket from 'ws';

const CONSOLE = process.env.QC50_CONSOLE ?? 'https://flocky.nolanle.dev';
const HUB_WSS = process.env.QC50_HUB_WSS ?? 'wss://api-flocky.nolanle.dev/nest/ws';
const USER_JSON = process.env.QC50_USER_JSON;
const ENABLED = process.env.QC50_E2E === '1' && Boolean(USER_JSON);

// PNG 4×4 deterministic — cùng input với scripts/smoke-e2e.mjs (infrastructure).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAD0lEQVR4nGP4jwQYiOMAANuQL9FuRbCyAAAAAElFTkSuQmCC',
  'base64',
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cancelledStatus = (body: unknown): string | undefined =>
  (body as { task?: { status?: string }; status?: string })?.task?.status ??
  (body as { status?: string })?.status;

interface Creds {
  owner_key: string;
  prov_key: string;
}

let creds: Creds;

/** WSS nest channel: gửi hello rồi trả về close code hub gửi lại. */
function nestChannelCloseCode(token: string, timeoutMs = 15_000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(HUB_WSS, { headers: { authorization: `Bearer ${token}` } });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WSS không đóng trong ${timeoutMs}ms`));
    }, timeoutMs);
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'hello',
          token,
          name: 'QC50-regression',
          hardware_manifest: {},
          capabilities: [],
          contract_version: '1.0',
        }),
      );
    });
    ws.on('message', (raw) => {
      // hub gửi error text trước rồi Close — chỉ đọc qua, close code là assert.
      void raw;
    });
    ws.on('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

describe.skipIf(!ENABLED)('hub regression E2E (#50 AC4) — qua console proxy + hub tunnel', () => {
  let ownerKey: string;
  let balanceBefore: number;

  beforeAll(async () => {
    creds = JSON.parse((await import('node:fs')).readFileSync(USER_JSON!, 'utf8')) as Creds;
    ownerKey = creds.owner_key;
    const auth = { authorization: `Bearer ${ownerKey}` };
    const r = await fetch(`${CONSOLE}/api/hub/credits/balance`, { headers: auth });
    expect(r.status, 'balance endpoint phải 200 với owner key').toBe(200);
    balanceBefore = (await r.json()).balance as number;
  });

  afterAll(async () => {
    // Không dọn user/key — 1 user test duy nhất dùng lại giữa các lần chạy suite.
  });

  test('cancel task đang racing → cancelled + refund đúng 1 lần, balance khôi phục', { testTimeout: 60_000 }, async () => {
    const auth = { authorization: `Bearer ${ownerKey}` };

    // 1) upload input
    let r = await fetch(`${CONSOLE}/api/hub/files`, { method: 'POST', headers: auth });
    expect(r.status).toBe(201);
    const up = (await r.json()) as { file_id: string; upload_url: string };
    r = await fetch(up.upload_url, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: PNG });
    expect(r.status).toBe(200);

    // 2) create task → debit
    r = await fetch(`${CONSOLE}/api/hub/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify({ capability_id: 'bg_remove', title: 'QC50 regression cancel', input_file_ids: [up.file_id] }),
    });
    expect(r.status).toBe(201);
    const task = (await r.json()) as { id: string };

    // 3) cancel
    r = await fetch(`${CONSOLE}/api/hub/tasks/${task.id}/cancel`, { method: 'POST', headers: auth });
    const cancelBody = await r.json();
    expect(r.status, JSON.stringify(cancelBody)).toBe(200);
    expect(cancelledStatus(cancelBody)).toBe('cancelled');

    // 4) ledger: debit −10 + refund +10 đúng 1 lần cho task này
    r = await fetch(`${CONSOLE}/api/hub/credits/history`, { headers: auth });
    const history = (await r.json()) as { entries: Array<{ kind: string; task_id?: string; amount: number }> };
    const mine = history.entries.filter((e) => e.task_id === task.id);
    expect(mine.filter((e) => e.kind === 'task_debit')).toHaveLength(1);
    expect(mine.filter((e) => e.kind === 'task_refund')).toHaveLength(1);
    const debit = mine.find((e) => e.kind === 'task_debit');
    const refund = mine.find((e) => e.kind === 'task_refund');
    expect(debit?.amount).toBe(-10);
    expect(refund?.amount).toBe(10);

    // 5) balance khôi phục
    r = await fetch(`${CONSOLE}/api/hub/credits/balance`, { headers: auth });
    expect((await r.json()).balance).toBe(balanceBefore);
  });

  test('double-cancel → 409 CONFLICT, không refund lần 2', { testTimeout: 60_000 }, async () => {
    const auth = { authorization: `Bearer ${ownerKey}` };

    let r = await fetch(`${CONSOLE}/api/hub/files`, { method: 'POST', headers: auth });
    const up = (await r.json()) as { file_id: string; upload_url: string };
    await fetch(up.upload_url, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: PNG });

    r = await fetch(`${CONSOLE}/api/hub/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify({ capability_id: 'bg_remove', title: 'QC50 regression double-cancel', input_file_ids: [up.file_id] }),
    });
    expect(r.status).toBe(201);
    const task = (await r.json()) as { id: string };

    // cancel lần 1 OK, lần 2 → 409
    r = await fetch(`${CONSOLE}/api/hub/tasks/${task.id}/cancel`, { method: 'POST', headers: auth });
    expect(r.status).toBe(200);
    r = await fetch(`${CONSOLE}/api/hub/tasks/${task.id}/cancel`, { method: 'POST', headers: auth });
    expect(r.status).toBe(409);
    const err = (await r.json()) as { error?: { code?: string } };
    expect(err.error?.code).toBe('CONFLICT');

    // ledger vẫn chỉ 1 refund
    r = await fetch(`${CONSOLE}/api/hub/credits/history`, { headers: auth });
    const history = (await r.json()) as { entries: Array<{ kind: string; task_id?: string }> };
    const refunds = history.entries.filter((e) => e.task_id === task.id && e.kind === 'task_refund');
    expect(refunds).toHaveLength(1);

    // balance nguyên
    r = await fetch(`${CONSOLE}/api/hub/credits/balance`, { headers: auth });
    expect((await r.json()).balance).toBe(balanceBefore);
  });

  test('kênh job WSS: token sai → Error + close 4401', { testTimeout: 30_000 }, async () => {
    const { code } = await nestChannelCloseCode('fkn_totally-wrong-token');
    expect(code).toBe(4401);
  });

  test('kênh job WSS: API key fk_ (không phải device token nest) → close 4403', { testTimeout: 30_000 }, async () => {
    const { code } = await nestChannelCloseCode(ownerKey);
    expect(code).toBe(4403);
  });

  test('sanity: sau suite, balance không đổi so với trước khi chạy', { testTimeout: 30_000 }, async () => {
    await sleep(1000);
    const r = await fetch(`${CONSOLE}/api/hub/credits/balance`, {
      headers: { authorization: `Bearer ${ownerKey}` },
    });
    expect((await r.json()).balance).toBe(balanceBefore);
  });
});
