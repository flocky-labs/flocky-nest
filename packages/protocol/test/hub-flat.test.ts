import { describe, expect, it } from 'vitest';
import { createEnvelope, NEST_PROTOCOL_VERSION } from '../src/index.js';
import { decodeHubToNestFlat, encodeNestToHubFlat } from '../src/hub-flat.js';
import type { HardwareManifest, NestToHubMessage } from '../src/index.js';
import type { CapabilityManifest } from '../src/messages.js';

const manifest: CapabilityManifest = {
  capabilities: [
    {
      capability_id: 'bg_remove',
      contract_version: '1.0',
      tools: [{ name: 'rembg', version: '2.0', models: ['u2net'] }],
      accepts: { input_max_mb: 20, formats: ['png', 'jpg'] },
    },
  ],
};

const hardware: HardwareManifest = {
  nest_name: 'Nest-Dev',
  os: 'linux x86_64',
  cpu: { model: 'Test', cores: 4 },
  gpu: { present: false },
  ram_gb: 8,
  max_concurrent_tasks: 2,
};

describe('encodeNestToHubFlat (nest → hub, wire thật của flocky-hub @ b2e93b6)', () => {
  it('hello: flatten manifest theo NestCapabilityEntry, name + contract_version top-level (D2)', () => {
    const message = createEnvelope('hello', {
      token: 'fkn_dev',
      protocol_version: NEST_PROTOCOL_VERSION,
      capability_manifest: manifest,
      hardware_manifest: hardware,
    }) as NestToHubMessage;
    const flat = JSON.parse(encodeNestToHubFlat(message)) as Record<string, unknown>;
    expect(flat).toEqual({
      type: 'hello',
      token: 'fkn_dev',
      name: 'Nest-Dev',
      hardware_manifest: hardware,
      capabilities: [
        { capability_id: 'bg_remove', contract_version: '1.0', input_max_mb: 20, formats: ['png', 'jpg'] },
      ],
      contract_version: '1.0',
    });
  });

  it('result_ready: self_check.passed → self_check.pass, có output_file_id + declared_sha256 (D5)', () => {
    const message = createEnvelope('result_ready', {
      task_id: 't-1',
      output_file_id: 'f_out',
      declared_sha256: 'ab'.repeat(32),
      metrics: { exec_ms: 120 },
      self_check: { passed: true, details: 'ok' },
    }) as NestToHubMessage;
    const flat = JSON.parse(encodeNestToHubFlat(message)) as Record<string, unknown>;
    expect(flat).toEqual({
      type: 'result_ready',
      task_id: 't-1',
      output_file_id: 'f_out',
      declared_sha256: 'ab'.repeat(32),
      metrics: { exec_ms: 120 },
      self_check: { pass: true, details: 'ok' },
    });
  });

  it('capability_update + bye: flat shape (D6/D7)', () => {
    const update = createEnvelope('capability_update', {
      capability_manifest: manifest,
    }) as NestToHubMessage;
    const flatUpdate = JSON.parse(encodeNestToHubFlat(update)) as Record<string, unknown>;
    expect(flatUpdate).toEqual({
      type: 'capability_update',
      capabilities: [
        { capability_id: 'bg_remove', contract_version: '1.0', input_max_mb: 20, formats: ['png', 'jpg'] },
      ],
    });
    const flatBye = JSON.parse(
      encodeNestToHubFlat(createEnvelope('bye', {}) as NestToHubMessage),
    ) as Record<string, unknown>;
    expect(flatBye).toEqual({ type: 'bye' });
  });
});

describe('decodeHubToNestFlat (hub → nest, JSON thật của hub)', () => {
  it('task_offer của hub (file_id, không contract_version) decode được (D10)', () => {
    const raw = JSON.stringify({
      type: 'task_offer',
      task_id: 't-1',
      capability_id: 'bg_remove',
      title: 'Tách nền',
      params: { quality: 'high' },
      inputs: [
        { file_id: 'f1', url: 'http://hub/hub/files/f1?exp=1&sig=x', bytes: 123, sha256: 'ab' },
      ],
      bid_deadline_ms: 3000,
    });
    const message = decodeHubToNestFlat(raw);
    expect(message.type).toBe('task_offer');
    if (message.type !== 'task_offer') throw new Error('unreachable');
    expect(message.payload.contract_version).toBeUndefined();
    expect(message.payload.inputs[0]).toEqual({
      file_id: 'f1',
      url: 'http://hub/hub/files/f1?exp=1&sig=x',
      bytes: 123,
      sha256: 'ab',
    });
  });

  it('task_assign của hub: output_file_id + output_upload_url (D11)', () => {
    const message = decodeHubToNestFlat(
      JSON.stringify({
        type: 'task_assign',
        task_id: 't-1',
        output_file_id: 'f_out',
        output_upload_url: 'http://hub/hub/files/f_out?method=PUT&sig=y',
        exec_deadline_ms: 1_800_000,
      }),
    );
    if (message.type !== 'task_assign') throw new Error('unreachable');
    expect(message.payload).toEqual({
      task_id: 't-1',
      output_file_id: 'f_out',
      output_upload_url: 'http://hub/hub/files/f_out?method=PUT&sig=y',
      exec_deadline_ms: 1_800_000,
    });
  });

  it('task_settled của hub: reward_credits pass-through khi có, bỏ qua khi thiếu (j201)', () => {
    const withReward = decodeHubToNestFlat(
      JSON.stringify({ type: 'task_settled', task_id: 't-1', outcome: 'accepted', reward_credits: 10 }),
    );
    expect(withReward.type).toBe('task_settled');
    if (withReward.type !== 'task_settled') throw new Error('unreachable');
    expect(withReward.payload).toEqual({ task_id: 't-1', outcome: 'accepted', reward_credits: 10 });

    const withoutReward = decodeHubToNestFlat(
      JSON.stringify({ type: 'task_settled', task_id: 't-2', outcome: 'failed' }),
    );
    if (withoutReward.type !== 'task_settled') throw new Error('unreachable');
    expect(withoutReward.payload).toEqual({ task_id: 't-2', outcome: 'failed' });
    expect(withoutReward.payload.reward_credits).toBeUndefined();
  });

  it('task_sync của hub: active[] + TaskStatus → tasks[] status chuẩn hoá (D14)', () => {
    const message = decodeHubToNestFlat(
      JSON.stringify({
        type: 'task_sync',
        active: [
          { task_id: 't-2', status: 'executing' },
          { task_id: 't-3', status: 'cancelled' },
          { task_id: 't-4', status: { failed: 'no_bidder' } },
        ],
      }),
    );
    if (message.type !== 'task_sync') throw new Error('unreachable');
    expect(message.payload.tasks).toEqual([
      { task_id: 't-2', status: 'active' },
      { task_id: 't-3', status: 'cancelled' },
      { task_id: 't-4', status: 'cancelled' },
    ]);
  });

  it('welcome của hub: contract_version + server_time_ms (D8)', () => {
    const message = decodeHubToNestFlat(
      JSON.stringify({
        type: 'welcome',
        session_id: '0192…',
        contract_version: '1.0',
        server_time_ms: 1_766_000_000_000,
      }),
    );
    if (message.type !== 'welcome') throw new Error('unreachable');
    expect(message.payload.session_id).toBe('0192…');
    expect(message.payload.server_time_ms).toBe(1_766_000_000_000);
  });

  it('capability_sync của hub: catalog KHÔNG contract_version vẫn decode được (D15)', () => {
    const message = decodeHubToNestFlat(
      JSON.stringify({
        type: 'capability_sync',
        catalog: [
          {
            capability_id: 'bg_remove',
            params_schema: { type: 'object' },
            input_max_mb: 20,
            formats: ['png'],
          },
        ],
      }),
    );
    if (message.type !== 'capability_sync') throw new Error('unreachable');
    expect(message.payload.catalog[0]?.contract_version).toBeUndefined();
  });

  it('type lạ → UNKNOWN_MESSAGE, JSON hỏng → MALFORMED_JSON', () => {
    expect(() => decodeHubToNestFlat('{"type":"lạ"}')).toThrowError(
      expect.objectContaining({ code: 'UNKNOWN_MESSAGE' }),
    );
    expect(() => decodeHubToNestFlat('không phải json')).toThrowError(
      expect.objectContaining({ code: 'MALFORMED_JSON' }),
    );
  });
});
