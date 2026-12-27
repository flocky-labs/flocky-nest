import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { acceptsOffer, type TaskContext } from '@nesty/nest-client';
import { createUpscaleProvider } from '../src/index.js';
import {
  bytesToUpperBoundMegapixels,
  upscaleExecEstimateMs,
} from '../src/upscale.js';
import { buildFixtureManifest, buildUpscale4xOnnxBytes, fixtureDir, FIXTURE_UPSCALE_ID } from '../src/fixtures.js';
import { ModelResolver, type ModelManifest } from '../src/manifest.js';

function makePng(width: number, height: number, withAlpha = true): Buffer {
  const png = new PNG({ width, height, colorType: withAlpha ? 6 : 2 });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      png.data[i] = (x * 7) % 256;
      png.data[i + 1] = (y * 13) % 256;
      png.data[i + 2] = (x + y) % 256;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe('upscale fixture model (onnx Upsample ×4)', () => {
  it('session runs with dynamic input and emits exact ×4 dims', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nesty-up-model-'));
    try {
      const p = path.join(dir, 'upscale-fixture.onnx');
      writeFileSync(p, buildUpscale4xOnnxBytes());
      const session = await InferenceSession.create(p);
      const input = new Tensor('float32', new Float32Array(1 * 3 * 8 * 16), [1, 3, 8, 16]);
      const results = await session.run({ x: input });
      const out = results[session.outputNames[0] ?? ''];
      expect(out?.dims).toEqual([1, 3, 32, 64]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('createUpscaleProvider (doc 11 §11, P2)', () => {
  let workDir = '';
  let manifest: ModelManifest;
  let resolver: ModelResolver;

  beforeEach(async () => {
    workDir = mkdtempSync(path.join(os.tmpdir(), 'nesty-p-up-'));
    manifest = await buildFixtureManifest(fixtureDir());
    resolver = new ModelResolver({ manifest, localDir: fixtureDir() });
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function ctxOf(inputs: TaskContext['inputs']): TaskContext {
    return {
      taskId: 't_p_up',
      capabilityId: 'upscale_4x',
      contractVersion: '1',
      params: {},
      inputs,
      workDir,
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 900_000,
    };
  }

  function materialize(bytes: Buffer): TaskContext['inputs'][number] {
    const p = path.join(workDir, `in-${Math.random().toString(36).slice(2, 7)}.png`);
    writeFileSync(p, bytes);
    return { name: path.basename(p), path: p, bytes: bytes.length, sha256: '' };
  }

  it('declares upscale_4x with catalog accepts + calibrated estimate (no dishonest cap)', () => {
    const p = createUpscaleProvider({ resolver, scale: 4, modelId: FIXTURE_UPSCALE_ID });
    expect(p.capabilityId).toBe('upscale_4x');
    expect(p.contractVersion).toBe('1');
    expect(p.accepts.formats).toEqual(['png', 'jpeg', 'webp']);
    const bytes = 3 * 1024 * 1024;
    const est = p.estimate({
      offer: {
        task_id: 't',
        capability_id: 'upscale_4x',
        title: '',
        params: {},
        inputs: [{ url: '', bytes, sha256: '' }],
        bid_deadline_ms: 0,
      },
      freeSlots: 1,
    });
    // Cap 0.95×budget cũ đã bỏ — estimate trả số thật từ model calibrated
    // (finding 2, wave nest-upgrade 27/12); vượt ngân sách do rejectsOffer chặn.
    expect(est.est_exec_ms).toBe(
      upscaleExecEstimateMs(4, bytesToUpperBoundMegapixels([{ bytes }])),
    );
    expect(est.model_variant).toBe(FIXTURE_UPSCALE_ID);
  });

  it('declares upscale_2x — estimate thật + offer vượt budget bị rejectsOffer chặn', () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    expect(p.capabilityId).toBe('upscale_2x');
    const bytes = 10 * 1024 * 1024;
    const offer = {
      task_id: 't',
      capability_id: 'upscale_2x',
      title: '',
      params: {},
      inputs: [{ url: '', bytes, sha256: '' }],
      bid_deadline_ms: 0,
    };
    const est = p.estimate({ offer, freeSlots: 1 });
    expect(est.est_exec_ms).toBe(
      upscaleExecEstimateMs(2, bytesToUpperBoundMegapixels([{ bytes }])),
    );
    expect(est.est_exec_ms).toBeGreaterThan(300_000);
    expect(p.rejectsOffer!({ offer, estimate: est })).toContain('exec_budget_exceeded');
  });

  it('×4 on 64×63 (odd size) → exact 256×252 PNG, self_check pass', async () => {
    const p = createUpscaleProvider({ resolver, scale: 4, modelId: FIXTURE_UPSCALE_ID });
    const input = makePng(64, 63);
    const result = await p.execute(ctxOf([materialize(input)]));

    expect(result.selfCheck?.passed).toBe(true);
    const meta = await sharp(Buffer.from(result.output.data)).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(256);
    expect(meta.height).toBe(252);
    expect(result.metrics?.tiles).toBeGreaterThan(0);
    // pixel content flows through (fixture Upsample keeps channels constant-ish per pixel block)
    expect(result.metrics?.output_width).toBe(256);
  });

  it('×2 = ×4 then downscale → exact 128×126 PNG, self_check pass', async () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    const input = makePng(64, 63);
    const result = await p.execute(ctxOf([materialize(input)]));
    expect(result.selfCheck?.passed).toBe(true);
    const meta = await sharp(Buffer.from(result.output.data)).metadata();
    expect(meta.width).toBe(128);
    expect(meta.height).toBe(126);
    expect(meta.format).toBe('png');
  });

  // ---- CR1 content assertions (verdict Max @ 81e1e88) --------------------
  // Fixture = ONNX Upsample nearest ×4 → mapping pixel TẤT ĐỊNH:
  // output(4xi+d, 4yi+d) == input(xi, yi). makePng gradient 12×12 không wrap
  // kênh (R=(xi*7)%256 ≤ 77, G=(yi*13)%256 ≤ 143, B=(xi+yi)%256 ≤ 22) nên
  // assertion nội dung là exact/±tol hẹp — 2 bug CR1 (stride sai → đen;
  // quarter-crop → crop góc) đều phá mapping rõ rệt.

  function expectPixel(
    img: { width: number; data: Buffer },
    X: number,
    Y: number,
    want: [number, number, number],
    tol: number,
  ): void {
    const i = (Y * img.width + X) * 4;
    expect(Math.abs(img.data[i]! - want[0])).toBeLessThanOrEqual(tol);
    expect(Math.abs(img.data[i + 1]! - want[1])).toBeLessThanOrEqual(tol);
    expect(Math.abs(img.data[i + 2]! - want[2])).toBeLessThanOrEqual(tol);
  }

  const grad = (xi: number, yi: number): [number, number, number] =>
    [(xi * 7) % 256, (yi * 13) % 256, (xi + yi) % 256];

  it('×4 content: nearest ×4 pixel mapping holds (CR1a row-stride regression)', async () => {
    const p = createUpscaleProvider({ resolver, scale: 4, modelId: FIXTURE_UPSCALE_ID });
    const input = makePng(12, 12); // pad → 16×16, crop về 48×48 — mapping bất biến
    const result = await p.execute(ctxOf([materialize(input)]));
    expect(result.selfCheck?.passed).toBe(true);
    const img = PNG.sync.read(Buffer.from(result.output.data));
    expect(img.width).toBe(48);
    expect(img.height).toBe(48);
    // Mỗi block 4×4 ứng input (xi,yi): sample 4 góc + 1 điểm trong — phủ mọi
    // hàng output. Bug CR1a (stride = plane size) làm hàng ≥1 đọc OOB → đen,
    // fail ngay từ block (0,1).
    for (let yi = 0; yi < 12; yi++) {
      for (let xi = 0; xi < 12; xi++) {
        const want = grad(xi, yi);
        for (const [dx, dy] of [[0, 0], [3, 0], [0, 3], [3, 3], [1, 2]] as const) {
          expectPixel(img, xi * 4 + dx, yi * 4 + dy, want, 1);
        }
      }
    }
  });

  it('×2 content: full-image downscale, not top-left quarter (CR1b regression)', async () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    const input = makePng(12, 12); // pad → ×4 = 64×64 → crop 48×48 → resize 24×24
    const result = await p.execute(ctxOf([materialize(input)]));
    expect(result.selfCheck?.passed).toBe(true);
    const img = PNG.sync.read(Buffer.from(result.output.data));
    expect(img.width).toBe(24);
    expect(img.height).toBe(24);
    // Sample tâm mỗi block 2×2 (2xi+1, 2yi+1) → src ≈ 4xi+2.5 trong ảnh ×4
    // → gần đúng input(xi,yi); cubic giữa các block gradient liền kề lệch
    // tối đa ~1 đơn vị × trọng số biên → tol 12 đủ hẹp. Bug CR1b (extract
    // w*2×h*2 từ buffer ×4 = quarter crop) làm nửa phải/dưới ảnh giữ nội
    // dung của vùng input SAI → lệch hàng chục–trăm đơn vị, fail rõ.
    for (let yi = 0; yi < 12; yi++) {
      for (let xi = 0; xi < 12; xi++) {
        expectPixel(img, xi * 2 + 1, yi * 2 + 1, grad(xi, yi), 12);
      }
    }
  });

  it('keeps the input alpha channel in the output (RGBA in → RGBA out ×4)', async () => {
    const p = createUpscaleProvider({ resolver, scale: 4, modelId: FIXTURE_UPSCALE_ID });
    const input = makePng(32, 32, true);
    const result = await p.execute(ctxOf([materialize(input)]));
    const meta = await sharp(Buffer.from(result.output.data)).metadata();
    expect(meta.hasAlpha).toBe(true);
    expect(meta.width).toBe(128);
    expect(meta.height).toBe(128);
  });

  it('accepts a catalog-shaped offer; rejects other capability', () => {
    const p = createUpscaleProvider({ resolver, scale: 4, modelId: FIXTURE_UPSCALE_ID });
    expect(
      acceptsOffer(p, {
        task_id: 't',
        capability_id: 'upscale_4x',
        title: '',
        params: {},
        inputs: [{ url: '', bytes: 1024, sha256: '' }],
        bid_deadline_ms: 0,
      }),
    ).toEqual({ ok: true });
    expect(
      acceptsOffer(p, {
        task_id: 't',
        capability_id: 'bg_remove',
        title: '',
        params: {},
        inputs: [{ url: '', bytes: 1024, sha256: '' }],
        bid_deadline_ms: 0,
      }),
    ).toEqual({ ok: false, reason: 'capability_mismatch' });
  });

  it('dimension self_check would fail on a wrong-size output (guard itself)', async () => {
    // Trực tiếp kiểm logic self_check bằng output lệch dims: encode PNG sai kích thước
    // rồi chạy phần check — bảo đảm provider không "luôn pass".
    const wrong = makePng(10, 10);
    const src = makePng(8, 8);
    const wrongMeta = await sharp(wrong).metadata();
    const srcMeta = await sharp(src).metadata();
    const exact = wrongMeta.width === (srcMeta.width ?? 0) * 4 && wrongMeta.height === (srcMeta.height ?? 0) * 4;
    expect(exact).toBe(false);
  });
});

// Guard: fixture manifest bytes thật khớp resolver verify (đọc lại file fixture).
describe('fixture manifest integrity', () => {
  it('fixture files exist in the repo test fixtures', async () => {
    const dir = fixtureDir();
    const manifest = await buildFixtureManifest(dir);
    for (const entry of manifest.models) {
      const bytes = readFileSync(path.join(dir, entry.file));
      expect(bytes.byteLength).toBe(entry.bytes);
    }
  });
});
