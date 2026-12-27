/**
 * Pin finding (1) — wave nest-upgrade 27/12: exec deadline → abort được xử lý
 * bằng worker.terminate() khi onnxruntime đang chạy native → Napi::Error
 * crash CẢ process daemon (Ken tái hiện 2 lần; repro script thấy rõ
 * `terminate called after throwing an instance of 'Napi::Error'`).
 *
 * Contract mới: abort → parent gửi cancel HỢP TÁC ({type:'cancel'}) + từ chối
 * promise với lỗi abort (task fail sạch theo policy hiện có) — KHÔNG BAO GIỜ
 * gọi terminate(); worker tự thoát tại checkpoint kế tiếp.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { Worker } from 'node:worker_threads';
import { runInWorker as runUpscaleInWorker } from '../src/upscale.js';
import { runInWorker as runBgRemoveInWorker } from '../src/bg-remove.js';

class FakeWorker extends EventEmitter {
  sent: unknown[] = [];
  terminateCalls = 0;
  postMessage(msg: unknown): void {
    this.sent.push(msg);
  }
  terminate(): Promise<number> {
    this.terminateCalls += 1;
    return Promise.resolve(1);
  }
  unref(): void {}
}

const UPSCALE_JOB = {
  modelPath: '/nonexistent/model.onnx',
  inputPath: '/nonexistent/input.png',
  outputPath: '/nonexistent/output.png',
  scale: 2 as const,
};
const BG_REMOVE_JOB = {
  modelPath: '/nonexistent/model.onnx',
  inputPath: '/nonexistent/input.png',
  outputPath: '/nonexistent/output.png',
  modelSize: 320,
};

describe('runInWorker — cancel hợp tác khi abort (không terminate daemon)', () => {
  it('upscale: abort → KHÔNG terminate, gửi {type:"cancel"}, reject sạch', async () => {
    const fake = new FakeWorker();
    const ac = new AbortController();
    const promise = runUpscaleInWorker(
      UPSCALE_JOB,
      ac.signal,
      () => fake as unknown as Worker,
    );
    ac.abort(new DOMException('exec_deadline_exceeded', 'AbortError'));
    await expect(promise).rejects.toThrow(/exec_deadline_exceeded/);
    expect(fake.terminateCalls).toBe(0);
    expect(fake.sent).toEqual([{ type: 'cancel' }]);
    // worker zombie thoát tại checkpoint — exit event phải không gây unhandled
    fake.emit('exit', 0);
  });

  it('bg_remove: abort → KHÔNG terminate, gửi {type:"cancel"}, reject sạch', async () => {
    const fake = new FakeWorker();
    const ac = new AbortController();
    const promise = runBgRemoveInWorker(
      BG_REMOVE_JOB,
      ac.signal,
      () => fake as unknown as Worker,
    );
    ac.abort(); // abort thường (cancel/task_sync) — không reason
    await expect(promise).rejects.toThrow(/bg_remove: aborted/);
    expect(fake.terminateCalls).toBe(0);
    expect(fake.sent).toEqual([{ type: 'cancel' }]);
    fake.emit('exit', 0);
  });

  it('abort khi signal đã aborted trước khi start → reject ngay, không spawn', async () => {
    const ac = new AbortController();
    ac.abort();
    let spawned = 0;
    const promise = runUpscaleInWorker(UPSCALE_JOB, ac.signal, () => {
      spawned += 1;
      return new FakeWorker() as unknown as Worker;
    });
    await expect(promise).rejects.toThrow(/aborted before it started/);
    expect(spawned).toBe(0);
  });

  it('worker xong việc bình thường → resolve như cũ (không đổi đường success)', async () => {
    const fake = new FakeWorker();
    const ac = new AbortController();
    const promise = runUpscaleInWorker(
      UPSCALE_JOB,
      ac.signal,
      () => fake as unknown as Worker,
    );
    fake.emit('message', { ok: true, bytes: 10, metrics: { tiles: 1 } });
    await expect(promise).resolves.toEqual({ ok: true, bytes: 10, metrics: { tiles: 1 } });
    expect(fake.terminateCalls).toBe(0);
    expect(fake.sent).toEqual([]);
  });
});
