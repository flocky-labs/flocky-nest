import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptsOffer } from '@nesty/nest-client';
import { createBgRemoveProvider, defaultModelPath } from '../src/index.js';
import type { TaskContext } from '@nesty/nest-client';

const FIXTURE = path.resolve(import.meta.dirname, 'fixtures/tiny-mask.onnx');

function makePng(width: number, height: number): { buffer: Buffer; path: string } {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      png.data[i] = x < width / 2 ? 255 : 0;
      png.data[i + 1] = 0;
      png.data[i + 2] = x < width / 2 ? 0 : 255;
      png.data[i + 3] = 255;
    }
  }
  const buffer = PNG.sync.write(png);
  return { buffer, path: '' };
}

describe('createBgRemoveProvider (NESTY-AC3)', () => {
  let workDir = '';

  beforeEach(() => {
    workDir = mkdtempSync(path.join(os.tmpdir(), 'nesty-bg-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function ctxOf(inputs: TaskContext['inputs'], signal = new AbortController().signal): TaskContext {
    return {
      taskId: 't_bg',
      capabilityId: 'bg_remove',
      contractVersion: '1.0',
      params: {},
      inputs,
      workDir,
      signal,
      deadlineAt: Date.now() + 60_000,
    };
  }

  function materialize(bytes: Buffer): TaskContext['inputs'][number] {
    const p = path.join(workDir, 'in.png');
    writeFileSync(p, bytes);
    return { name: 'in.png', path: p, bytes: bytes.length, sha256: '' };
  }

  it('manifest: capability bg_remove, formats png, model u2netp', () => {
    const p = createBgRemoveProvider({ modelPath: FIXTURE });
    expect(p.capabilityId).toBe('bg_remove');
    expect(p.contractVersion).toBe('1.0');
    expect(p.accepts).toEqual({ input_max_mb: 25, formats: ['png'] });
    expect(p.tools[0]?.models).toEqual(['tiny-mask']);
    const est = p.estimate({
      offer: {
        type: 'task_offer',
        task_id: 't',
        capability_id: 'bg_remove',
        title: '',
        bid_deadline_ms: 0,
        inputs: [{ file_id: 'f', bytes: 250_000 }],
      },
      freeSlots: 1,
    });
    expect(est.model_variant).toBe('tiny-mask');
    expect(est.est_exec_ms).toBeGreaterThan(1_000);
  });

  it('execute với fixture onnx → output PNG same size + self_check pass', async () => {
    const p = createBgRemoveProvider({ modelPath: FIXTURE });
    const { buffer } = makePng(40, 30);
    const out = await p.execute(ctxOf([materialize(buffer)]));
    expect(out.output.contentType).toBe('image/png');
    expect(out.output.filename).toBe('output.png');
    const decoded = PNG.sync.read(Buffer.from(out.output.data));
    expect(decoded.width).toBe(40);
    expect(decoded.height).toBe(30);
    expect(decoded.data.length).toBe(40 * 30 * 4);
    // alpha phải biến thiên (mask từ model), không phải tất cả 255
    const alphas = new Set<number>();
    for (let i = 3; i < decoded.data.length; i += 4) alphas.add(decoded.data[i]);
    expect(alphas.size).toBeGreaterThan(0);
    expect(out.selfCheck?.passed).toBe(true);
    expect(out.metrics).toMatchObject({ provider: 'u2netp', input_width: 40, input_height: 30 });
    // output file nằm trong workDir của task
    expect(readFileSync(path.join(workDir, 'output.png')).length).toBe(out.output.data.length);
  }, 30_000);

  it('thiếu input → throw', async () => {
    const p = createBgRemoveProvider({ modelPath: FIXTURE });
    await expect(p.execute(ctxOf([]))).rejects.toThrow('missing input');
  });

  it('model path sai → throw model_not_found', async () => {
    const p = createBgRemoveProvider({ modelPath: path.join(workDir, 'khong-ton-tai.onnx') });
    const { buffer } = makePng(8, 8);
    await expect(p.execute(ctxOf([materialize(buffer)]))).rejects.toThrow('model_not_found');
  }, 30_000);

  it('input không phải PNG → throw từ worker', async () => {
    const p = createBgRemoveProvider({ modelPath: FIXTURE });
    const junk = Buffer.from('day-khong-phai-png');
    await expect(p.execute(ctxOf([materialize(junk)]))).rejects.toThrow();
  }, 30_000);

  it('abort trước khi chạy → reject, không spawn worker', async () => {
    const p = createBgRemoveProvider({ modelPath: FIXTURE });
    const ac = new AbortController();
    ac.abort();
    const { buffer } = makePng(8, 8);
    await expect(p.execute(ctxOf([materialize(buffer)], ac.signal))).rejects.toThrow('aborted');
  });

  it('acceptsOffer: input quá lớn → input_too_large', () => {
    const p = createBgRemoveProvider({ inputMaxMb: 1 });
    const verdict = acceptsOffer(p, {
      type: 'task_offer',
      task_id: 't',
      capability_id: 'bg_remove',
      title: '',
      bid_deadline_ms: 0,
      inputs: [{ file_id: 'f', bytes: 2 * 1024 * 1024 }],
    });
    expect(verdict).toEqual({ ok: false, reason: 'input_too_large' });
  });

  it('defaultModelPath() trỏ tới u2netp bundle và tồn tại', () => {
    const p = defaultModelPath();
    // path.join — separator-neutral (win32 trả `\`, literal `/` luôn false).
    expect(p.endsWith(path.join('models', 'u2netp.onnx'))).toBe(true);
    expect(readFileSync(p).length).toBeGreaterThan(4_000_000);
  });
});
