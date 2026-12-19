import { describe, expect, it } from 'vitest';
import {
  ENVELOPE_VERSION,
  NEST_PROTOCOL_VERSION,
  ProtocolError,
  createEnvelope,
  decodeHubToNest,
  decodeNestToHub,
  encodeHubToNest,
  encodeNestToHub,
  parseEnvelope,
  type BidPayload,
  type CapabilityManifest,
  type HardwareManifest,
  type HelloPayload,
  type HubToNestMessage,
  type NestToHubMessage,
  type TaskOfferPayload,
} from '../src/index.js';

const manifest: CapabilityManifest = {
  capabilities: [
    {
      capability_id: 'bg_remove',
      contract_version: '1.0',
      tools: [{ name: 'rembg', version: '2.0.57', models: ['isnet', 'u2net'] }],
      accepts: { input_max_mb: 25, formats: ['png', 'jpg', 'webp'] },
    },
  ],
};

const hardware: HardwareManifest = {
  nest_name: 'Nest-Nolan-01',
  os: 'macos 15.2, arm64',
  cpu: { model: 'Apple M4', cores: 10 },
  gpu: { present: true, model: 'M4 GPU', vram_gb: null },
  ram_gb: 32,
  network: { bandwidth_mbps: 300 },
  max_concurrent_tasks: 2,
  availability: { always: false, windows: ['18:00-23:30', 'weekend'] },
};

const env = <T extends string, P>(type: T, payload: P) =>
  createEnvelope(type, payload, { msgId: 'm_test', ts: '2026-12-13T10:00:00Z' });

describe('envelope', () => {
  it('tạo envelope đúng shape doc 07 §5', () => {
    const e = env('bye', {});
    expect(e).toEqual({
      type: 'bye',
      v: ENVELOPE_VERSION,
      msg_id: 'm_test',
      ts: '2026-12-13T10:00:00Z',
      payload: {},
    });
  });

  it('msg_id tự sinh có tiền tố m_', () => {
    expect(createEnvelope('bye', {}).msg_id).toMatch(/^m_/);
  });

  it('từ chối JSON hỏng', () => {
    expect(() => parseEnvelope('{oops')).toThrowError(
      expect.objectContaining({ code: 'MALFORMED_JSON' }),
    );
  });

  it('từ chối envelope version khác 1', () => {
    expect(() => parseEnvelope(JSON.stringify({ ...env('bye', {}), v: 2 }))).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }),
    );
  });

  it('từ chối thiếu msg_id / ts / payload', () => {
    const base = env('bye', {});
    for (const broken of [
      { ...base, msg_id: undefined },
      { ...base, ts: 'không-phải-iso' },
      { ...base, payload: 'chuỗi' },
    ]) {
      expect(() => parseEnvelope(JSON.stringify(broken))).toThrowError(
        expect.objectContaining({ code: 'INVALID_ENVELOPE' }),
      );
    }
  });
});

describe('decode hub → nest', () => {
  const cases: HubToNestMessage[] = [
    env('welcome', { session_id: 's_01', contract_version: '1.0' }),
    env('pong', { server_time_ms: 1_765_000_000_000 }),
    env('task_offer', {
      task_id: 't_01H',
      capability_id: 'bg_remove',
      contract_version: '1.0',
      title: 'Tách nền sản phẩm',
      params: { model: 'isnet', threshold: 0.9 },
      inputs: [
        {
          name: 'image',
          url: 'https://files.flock.example/t_01H/in.png?sig=abc',
          bytes: 204_800,
          sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
        },
      ],
      bid_deadline_ms: 3000,
      est_output_mb: 0.3,
    }),
    env('task_assign', {
      task_id: 't_01H',
      upload_urls: { result: 'https://files.flock.example/t_01H/upload/n_ab12?sig=abc' },
      exec_deadline_ms: 120_000,
    }),
    env('task_cancel', { task_id: 't_01H', reason: 'client_cancelled' }),
    env('task_settled', { task_id: 't_01H', outcome: 'accepted', reputation_delta: 0.2 }),
    env('task_sync', { tasks: [{ task_id: 't_01H', status: 'cancelled' }] }),
    env('capability_sync', {
      catalog: [{ capability_id: 'bg_remove', contract_version: '1.0', input_max_mb: 25 }],
    }),
    env('error', { code: 'INPUT_CORRUPT', message: 'sha256 không khớp' }),
  ];

  it.each(cases.map((c) => [c.type, c] as const))('round-trip %s', (_type, message) => {
    const raw = encodeHubToNest(message);
    expect(decodeHubToNest(raw)).toEqual(message);
  });

  it('ném UNKNOWN_MESSAGE với type lạ', () => {
    expect(() => decodeHubToNest(JSON.stringify(env('khong_ton_tai', {})))).toThrowError(
      expect.objectContaining({ code: 'UNKNOWN_MESSAGE' }),
    );
  });

  it('ném INVALID_PAYLOAD khi task_offer thiếu inputs', () => {
    const bad = env('task_offer', {
      task_id: 't_1',
      capability_id: 'bg_remove',
      contract_version: '1.0',
      title: 'x',
      params: {},
      bid_deadline_ms: 3000,
    });
    expect(() => decodeHubToNest(JSON.stringify(bad))).toThrowError(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
    );
  });

  it('ném INVALID_PAYLOAD khi outcome task_settled lạ', () => {
    const bad = env('task_settled', { task_id: 't_1', outcome: 'winner' });
    expect(() => decodeHubToNest(JSON.stringify(bad))).toThrow(ProtocolError);
  });
});

describe('decode nest → hub', () => {
  const hello: HelloPayload = {
    token: 'fkn_example',
    protocol_version: NEST_PROTOCOL_VERSION,
    capability_manifest: manifest,
    hardware_manifest: hardware,
  };
  const bid: BidPayload = {
    task_id: 't_01H',
    est_wait_ms: 800,
    est_exec_ms: 3500,
    model_variant: 'isnet',
    slot: 1,
  };
  const cases: NestToHubMessage[] = [
    env('hello', hello),
    env('ping', { free_slots: 1, load: { cpu_pct: 12.5, gpu_pct: 40 } }),
    env('bid', bid),
    env('result_ready', {
      task_id: 't_01H',
      output: {
        url: 'https://files.flock.example/t_01H/r_ab12/out.png',
        bytes: 314_572,
        sha256: '3b1f'.repeat(16),
      },
      metrics: { exec_ms: 4100, model_used: 'isnet', used_gpu: true },
      self_check: { passed: true, details: 'output dims match input' },
    }),
    env('capability_update', { capability_manifest: manifest }),
    env('bye', {}),
  ];

  it.each(cases.map((c) => [c.type, c] as const))('round-trip %s', (_type, message) => {
    const raw = encodeNestToHub(message);
    expect(decodeNestToHub(raw)).toEqual(message);
  });

  it('ném INVALID_PAYLOAD khi bid thiếu model_variant (phải là string | null)', () => {
    const bad = env('bid', { task_id: 't_1', est_wait_ms: 1, est_exec_ms: 1, slot: 0 });
    expect(() => decodeNestToHub(JSON.stringify(bad))).toThrowError(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' }),
    );
  });

  it('ném UNKNOWN_MESSAGE khi gửi message của hub', () => {
    expect(() => decodeNestToHub(JSON.stringify(env('welcome', { session_id: 's' })))).toThrowError(
      expect.objectContaining({ code: 'UNKNOWN_MESSAGE' }),
    );
  });
});

describe('ví dụ trong doc 07 §5', () => {
  it('task_offer mẫu decode được (bỏ các trường mở rộng không bắt buộc)', () => {
    const offer: TaskOfferPayload = {
      task_id: 't_01H',
      capability_id: 'bg_remove',
      contract_version: '1.0',
      title: 'Tách nền sản phẩm',
      params: { model: 'isnet', threshold: 0.9 },
      inputs: [
        {
          name: 'image',
          url: 'https://files.flock.example/t_01H/in.png?sig=...',
          bytes: 204_800,
          sha256: '9f86',
        },
      ],
      bid_deadline_ms: 3000,
      est_output_mb: 0.3,
    };
    expect(decodeHubToNest(encodeHubToNest(env('task_offer', offer))).payload).toEqual(offer);
  });
});
