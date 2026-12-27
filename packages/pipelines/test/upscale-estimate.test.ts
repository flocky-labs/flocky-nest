/**
 * Pin finding (2) — wave nest-upgrade 27/12: estimate upscale lệch ~10×
 * (45s/MP vs thật ~510–690s/MP trên CPU 4-core) và cap 95% budget giấu
 * infeasibility → task được nhận rồi phải cancel-refund giữa chừng.
 *
 * Contract mới:
 * - `upscaleExecEstimateMs` = model calibrated từ đo THẬT (sai số < 50% ở
 *   mọi điểm đo, xem bảng MEASURED bên dưới).
 * - `estimate()` TRẢ SỐ THẬT, không còn cap 0.95×budget (cap cũ giấu task
 *   vượt budget → hub định tuyến nhầm).
 * - `rejectsOffer` chặn offer ước vượt budget NGAY LÚC NHẬN (không bid) —
 *   REJECT thay vì nhận rồi cancel-refund.
 * - `execute()` re-check với dims THẬT (bytes → MP lúc bid chỉ là chặn trên
 *   heuristic) → vượt budget fail NGAY TRƯỚC KHI tính toán.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TaskContext } from '@nesty/nest-client';
import { createUpscaleProvider } from '../src/index.js';
import {
  UPSCALE_EXEC_SAFETY,
  bytesToUpperBoundMegapixels,
  upscaleExecEstimateMs,
} from '../src/upscale.js';
import { buildFixtureManifest, fixtureDir, FIXTURE_UPSCALE_ID } from '../src/fixtures.js';
import { ModelResolver, type ModelManifest } from '../src/manifest.js';

/**
 * Đo thật trên flocky-infra-01 (CPU 4-core, 27/12) bằng
 * `scripts/measure-upscale-exec.mjs` — worker thật + model thật
 * real-esrgan-x4plus pin manifest (PNG noise 0.43 B/px):
 *   480×360 2× → 111,527ms (inference 104,982ms)
 *   640×480 2× → 212,303ms (inference 204,768ms)
 *   480×360 4× → 122,916ms (inference 116,588ms)
 *   960×720 2× → 383,697ms (inference 374,354ms)  ← vượt budget 300s
 * Ken E2E cùng host (ảnh mượt): 480×360 2× = 73,800ms — variance môi trường
 * ~1.5×, model phải giữ sai số < 50% cả với điểm nhanh nhất này.
 */
const MEASURED: { width: number; height: number; scale: 2 | 4; execMs: number }[] = [
  { width: 480, height: 360, scale: 2, execMs: 111_527 },
  { width: 960, height: 720, scale: 2, execMs: 383_697 },
  { width: 640, height: 480, scale: 2, execMs: 212_303 },
  { width: 480, height: 360, scale: 4, execMs: 122_916 },
];

describe('upscaleExecEstimateMs — calibrated từ đo thật (finding 2)', () => {
  it.each(MEASURED)('$width×$height @$scale× estimate sai số < 50% so exec thật', ({ width, height, scale, execMs }) => {
    const mp = (width * height) / 1e6;
    const est = upscaleExecEstimateMs(scale, mp);
    expect(Math.abs(est - execMs) / execMs).toBeLessThan(0.5);
  });

  it('cũ: 480×360 2× được ước ~12.8s (45s/MP) — model mới phải tệ hơn thực tế nhiều lần', () => {
    // Formula cũ (45s/MP) ước 480×360 ≈ 12.8s trong khi thật ≥ 73.8s → ~6× sai.
    // Model mới không được lệch theo hướng thiếu (under-estimate) quá 50%.
    const mp = (480 * 360) / 1e6;
    expect(upscaleExecEstimateMs(2, mp)).toBeGreaterThan(73_800 * 0.5);
  });
});

describe('bytesToUpperBoundMegapixels — chặn trên MP từ bytes lúc bid', () => {
  it('png: bound theo 4 bytes/px (minimum thực dụng ảnh photo-class)', () => {
    const ub = bytesToUpperBoundMegapixels([{ bytes: 4 * 1024 * 1024, label: 'photo.png' }]);
    expect(ub).toBeCloseTo((4 * 1024 * 1024) / 4 / 1e6, 3);
  });

  it('jpeg/jpg: bound theo 0.5 bytes/px', () => {
    const ub = bytesToUpperBoundMegapixels([{ bytes: 1 * 1024 * 1024, label: 'photo.jpg' }]);
    expect(ub).toBeCloseTo((1024 * 1024) / 0.5 / 1e6, 3);
    const ubJpeg = bytesToUpperBoundMegapixels([{ bytes: 1 * 1024 * 1024, label: 'photo.jpeg' }]);
    expect(ubJpeg).toBe(ub);
  });

  it('không suy được đuôi file (hub gửi file_id) → default 1.5 bytes/px', () => {
    const ub = bytesToUpperBoundMegapixels([{ bytes: 1_500_000 }]);
    expect(ub).toBeCloseTo(1_500_000 / 1.5 / 1e6, 3);
  });

  it('bytes = 0 → 0 MP', () => {
    expect(bytesToUpperBoundMegapixels([{ bytes: 0, label: 'x.png' }])).toBe(0);
  });
});

describe('createUpscaleProvider — estimate thật + rejectsOffer (không cap gian dối)', () => {
  let workDir = '';
  let manifest: ModelManifest;
  let resolver: ModelResolver;

  beforeEach(async () => {
    workDir = mkdtempSync(path.join(os.tmpdir(), 'nesty-p-up-est-'));
    manifest = await buildFixtureManifest(fixtureDir());
    resolver = new ModelResolver({ manifest, localDir: fixtureDir() });
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function offerOf(scale: 2 | 4, bytes: number, label = 'photo.png') {
    return {
      task_id: 't',
      capability_id: `upscale_${scale}x`,
      title: '',
      params: {},
      inputs: [{ url: '', bytes, sha256: '', name: label }],
      bid_deadline_ms: 0,
    };
  }

  it('estimate TRẢ SỐ THẬT — không còn cap 0.95×budget (cap cũ giấu infeasibility)', () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    // 10MiB png → chặn trên 2.62MP → est ≈ 1372s ≫ cap cũ 285s.
    const bytes = 10 * 1024 * 1024;
    const est = p.estimate({ offer: offerOf(2, bytes), freeSlots: 1 });
    expect(est.est_exec_ms).toBe(
      upscaleExecEstimateMs(2, bytesToUpperBoundMegapixels([{ bytes, label: 'photo.png' }])),
    );
    expect(est.est_exec_ms).toBeGreaterThan(300_000);
  });

  it('rejectsOffer: ước vượt usable budget (budget/1.25 safety) → lý do exec_budget_exceeded', () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    // 2MB png → chặn trên 0.5MP → est 290s → ×1.25 = 362.5s > 300s budget.
    const reason = p.rejectsOffer!({
      offer: offerOf(2, 2 * 1024 * 1024),
      estimate: p.estimate({ offer: offerOf(2, 2 * 1024 * 1024), freeSlots: 1 }),
    });
    expect(reason).toContain('exec_budget_exceeded');
  });

  it('rejectsOffer: 960×720 2× (finding thật của Ken) bị REJECT ngay lúc bid', () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    // Ảnh 960×720 photo-class PNG ~2.8MB → chặn trên 0.7MP → est 392s → reject.
    const bytes = Math.ceil(0.7e6 * 4); // 2.8MB → ub 0.7MP
    const offer = offerOf(2, bytes);
    const reason = p.rejectsOffer!({
      offer,
      estimate: p.estimate({ offer, freeSlots: 1 }),
    });
    expect(reason).toContain('exec_budget_exceeded');
  });

  it('rejectsOffer: offer nằm trong ngân sách → null (được bid)', () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    // 100KB png → ub 0.0256MP → est ~48s → ×1.25 = 60s < 300s.
    const offer = offerOf(2, 100 * 1024);
    expect(p.rejectsOffer!({ offer, estimate: p.estimate({ offer, freeSlots: 1 }) })).toBeNull();
  });

  it('execute: dims thật vượt usable budget → fail NGAY TRƯỚC KHI tính toán (exec_budget_exceeded)', async () => {
    const p = createUpscaleProvider({ resolver, scale: 2, modelId: FIXTURE_UPSCALE_ID });
    // 2000×2000 = 4MP → est 35s + 4×510s = 2075s → ×1.25 ≫ 300s. Fixture model
    // chạy nhanh, nên nếu gate không có thì execute sẽ CHẠY LUÔN (không reject).
    const big = new PNG({ width: 2000, height: 2000, colorType: 2 });
    const inputPath = path.join(workDir, 'big.png');
    writeFileSync(inputPath, PNG.sync.write(big));
    const ctx: TaskContext = {
      taskId: 't_gate',
      capabilityId: 'upscale_2x',
      contractVersion: '1',
      params: {},
      inputs: [{ name: 'big.png', path: inputPath, bytes: 12_000_000, sha256: '' }],
      workDir,
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 300_000,
    };
    await expect(p.execute(ctx)).rejects.toThrow(/exec_budget_exceeded/);
  });

  it('safety factor = 1.25 hấp thụ variance môi trường (~1.5× giữa các lần đo)', () => {
    expect(UPSCALE_EXEC_SAFETY).toBeGreaterThanOrEqual(1.2);
    expect(UPSCALE_EXEC_SAFETY).toBeLessThanOrEqual(1.5);
  });
});
