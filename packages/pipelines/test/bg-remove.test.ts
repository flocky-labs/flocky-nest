import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptsOffer, type TaskContext } from '@nesty/nest-client';
import { createBgRemoveProvider } from '../src/index.js';
import { buildFixtureManifest, fixtureDir, FIXTURE_BG_REMOVE_ID } from '../src/fixtures.js';
import { ModelResolver, type ModelManifest } from '../src/manifest.js';

function makePng(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      png.data[i] = x < width / 2 ? 255 : 30;
      png.data[i + 1] = y < height / 2 ? 128 : 0;
      png.data[i + 2] = 90;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe('createBgRemoveProvider (@nesty/pipelines, doc 11 §11)', () => {
  let workDir = '';
  let manifest: ModelManifest;
  let resolver: ModelResolver;

  beforeEach(async () => {
    workDir = mkdtempSync(path.join(os.tmpdir(), 'nesty-p-bg-'));
    manifest = await buildFixtureManifest(fixtureDir());
    resolver = new ModelResolver({ manifest, localDir: fixtureDir() });
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function ctxOf(inputs: TaskContext['inputs']): TaskContext {
    return {
      taskId: 't_p_bg',
      capabilityId: 'bg_remove',
      contractVersion: '1',
      params: {},
      inputs,
      workDir,
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 60_000,
    };
  }

  function materialize(bytes: Buffer): TaskContext['inputs'][number] {
    const p = path.join(workDir, 'in.png');
    writeFileSync(p, bytes);
    return { name: 'in.png', path: p, bytes: bytes.length, sha256: '' };
  }

  it('declares the staging catalog contract (bg_remove / formats png-jpeg-webp / 20MB)', () => {
    const p = createBgRemoveProvider({ resolver, modelId: FIXTURE_BG_REMOVE_ID });
    expect(p.capabilityId).toBe('bg_remove');
    expect(p.contractVersion).toBe('1');
    expect(p.accepts).toEqual({ input_max_mb: 20, formats: ['png', 'jpeg', 'webp'] });
  });

  it('accepts a catalog-shaped offer (acceptsOffer)', () => {
    const p = createBgRemoveProvider({ resolver, modelId: FIXTURE_BG_REMOVE_ID });
    const verdict = acceptsOffer(p, {
      task_id: 't',
      capability_id: 'bg_remove',
      title: '',
      params: {},
      inputs: [{ url: 'http://x', bytes: 100, sha256: '' }],
      bid_deadline_ms: 0,
    });
    expect(verdict).toEqual({ ok: true });
  });

  it('estimate stays inside the 60s catalog budget', () => {
    const p = createBgRemoveProvider({ resolver, modelId: FIXTURE_BG_REMOVE_ID });
    const est = p.estimate({
      offer: {
        task_id: 't',
        capability_id: 'bg_remove',
        title: '',
        params: {},
        inputs: [{ url: '', bytes: 5 * 1024 * 1024, sha256: '' }],
        bid_deadline_ms: 0,
      },
      freeSlots: 1,
    });
    expect(est.est_exec_ms).toBeGreaterThan(0);
    expect(est.est_exec_ms).toBeLessThanOrEqual(55_000);
    expect(est.model_variant).toBe(FIXTURE_BG_REMOVE_ID);
  });

  it('execute (fixture inference) → PNG RGBA same dims, alpha, self_check pass', async () => {
    const p = createBgRemoveProvider({ resolver, modelId: FIXTURE_BG_REMOVE_ID });
    const input = makePng(64, 64);
    const result = await p.execute(ctxOf([materialize(input)]));

    expect(result.selfCheck?.passed).toBe(true);
    const out = sharp(Buffer.from(result.output.data));
    const meta = await out.metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(64);
    expect(meta.height).toBe(64);
    expect(meta.hasAlpha).toBe(true);
    // alpha thật (kênh alpha tồn tại trong raw RGBA)
    const raw = await out.ensureAlpha().raw().toBuffer();
    const alphas = new Set<number>();
    for (let i = 0; i < 64 * 64; i++) alphas.add(raw[i * 4 + 3] ?? 255);
    expect(alphas.size).toBeGreaterThan(1);
    expect(result.metrics?.input_width).toBe(64);
  });

  it('missing input → clear error', async () => {
    const p = createBgRemoveProvider({ resolver, modelId: FIXTURE_BG_REMOVE_ID });
    await expect(p.execute(ctxOf([]))).rejects.toThrowError(/missing input/);
  });
});
