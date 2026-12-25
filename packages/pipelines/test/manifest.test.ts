import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ModelError,
  ModelResolver,
  parseManifest,
  readManifestFile,
} from '../src/manifest.js';
import { buildFixtureManifest, buildUpscale4xOnnxBytes } from '../src/fixtures.js';

describe('parseManifest', () => {
  it('parses a valid manifest', () => {
    const manifest = parseManifest(
      JSON.stringify({
        manifest_version: 1,
        models: [
          {
            id: 'm1',
            pipeline: 'bg_remove',
            version: '1.0.0',
            sha256: 'ABCD',
            bytes: 10,
            file: 'm1.onnx',
            upstream_source: 'x',
            status: 'pending',
            config: { input_size: 1024 },
          },
        ],
      }),
    );
    expect(manifest.models[0]?.sha256).toBe('abcd');
    expect(manifest.models[0]?.status).toBe('pending');
  });

  it('rejects bad shapes (fail-closed)', () => {
    expect(() => parseManifest('not json')).toThrowError(ModelError);
    expect(() => parseManifest('{"models":[]}')).toThrowError(/manifest_version/);
    expect(() =>
      parseManifest(
        JSON.stringify({ manifest_version: 1, models: [{ id: 'x' }] }),
      ),
    ).toThrowError(/bad model entry/);
  });

  it('readManifestFile reads repo fixture manifest builder output', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nesty-man-'));
    try {
      const manifest = await buildFixtureManifest(dir);
      const p = path.join(dir, 'manifest.json');
      writeFileSync(p, JSON.stringify(manifest));
      const parsed = await readManifestFile(p);
      expect(parsed.models).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ModelResolver (local dir)', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'nesty-res-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('ensures a pinned local model + verifies hash', async () => {
    const manifest = await buildFixtureManifest(dir);
    const resolver = new ModelResolver({ manifest, localDir: dir });
    const resolved = await resolver.ensure('real-esrgan-x4plus');
    expect(resolved.path.endsWith('upscale-fixture.onnx')).toBe(true);
    // second ensure → cache hit, same path
    expect((await resolver.ensure('real-esrgan-x4plus')).path).toBe(resolved.path);
  });

  it('refuses to load on sha256 mismatch (no silent swap)', async () => {
    const manifest = await buildFixtureManifest(dir);
    const tampered = { ...manifest, models: manifest.models.map((m) => ({ ...m, sha256: 'ff'.repeat(32) })) };
    const resolver = new ModelResolver({ manifest: tampered, localDir: dir });
    await expect(resolver.ensure('real-esrgan-x4plus')).rejects.toThrowError(/sha256 .* refusing to load/);
  });

  it('refuses to load on byte-size mismatch', async () => {
    const manifest = await buildFixtureManifest(dir);
    const tampered = { ...manifest, models: manifest.models.map((m) => ({ ...m, bytes: m.bytes + 1 })) };
    const resolver = new ModelResolver({ manifest: tampered, localDir: dir });
    await expect(resolver.ensure('real-esrgan-x4plus')).rejects.toThrowError(ModelError);
  });

  it('refuses pending entries', async () => {
    const manifest = await buildFixtureManifest(dir);
    const pending = {
      ...manifest,
      models: manifest.models.map((m) => ({ ...m, status: 'pending' as const })),
    };
    const resolver = new ModelResolver({ manifest: pending, localDir: dir });
    await expect(resolver.ensure('real-esrgan-x4plus')).rejects.toThrowError(/MODEL_NOT_PINNED|pending/);
  });

  it('errors clearly when the model id is unknown', async () => {
    const manifest = await buildFixtureManifest(dir);
    const resolver = new ModelResolver({ manifest, localDir: dir });
    expect(() => resolver.entry('nope')).toThrowError(ModelError);
    await expect(resolver.ensure('nope')).rejects.toThrowError(/not present in the model manifest/);
  });
});

describe('ModelResolver (CDN path behind config)', () => {
  let dir = '';
  let cacheDir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'nesty-cdn-src-'));
    cacheDir = mkdtempSync(path.join(os.tmpdir(), 'nesty-cdn-cache-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('downloads, verifies, caches; no refetch on cache hit', async () => {
    const manifest = await buildFixtureManifest(dir);
    const bytes = buildUpscale4xOnnxBytes();
    let fetches = 0;
    const fakeFetch = (async () => {
      fetches += 1;
      return new Response(bytes as unknown as BodyInit, { status: 200 });
    }) as typeof globalThis.fetch;
    const resolver = new ModelResolver({
      manifest,
      cdnBase: 'https://cdn.nolanle.dev/models',
      cacheDir,
      fetch: fakeFetch,
    });
    const resolved = await resolver.ensure('real-esrgan-x4plus');
    expect(fetches).toBe(1);
    expect(readFileSync(resolved.path)).toEqual(bytes);
    expect(resolved.path.includes(path.join(cacheDir, 'real-esrgan-x4plus'))).toBe(true);
    await resolver.ensure('real-esrgan-x4plus');
    expect(fetches).toBe(1);
  });

  it('re-downloads when the cache file is corrupt', async () => {
    const manifest = await buildFixtureManifest(dir);
    const bytes = buildUpscale4xOnnxBytes();
    let fetches = 0;
    const fakeFetch = (async () => {
      fetches += 1;
      return new Response(bytes as unknown as BodyInit, { status: 200 });
    }) as typeof globalThis.fetch;
    const resolver = new ModelResolver({
      manifest,
      cdnBase: 'https://cdn.nolanle.dev/models',
      cacheDir,
      fetch: fakeFetch,
    });
    await resolver.ensure('real-esrgan-x4plus');
    // Tamper with the cache → a fresh resolver (app restart) re-verifies and re-downloads.
    writeFileSync(path.join(cacheDir, 'real-esrgan-x4plus', manifest.models[1]!.version, manifest.models[1]!.file), 'corrupt');
    const fresh = new ModelResolver({
      manifest,
      cdnBase: 'https://cdn.nolanle.dev/models',
      cacheDir,
      fetch: fakeFetch,
    });
    await fresh.ensure('real-esrgan-x4plus');
    expect(fetches).toBe(2);
  });

  it('fails closed on a bad CDN response', async () => {
    const manifest = await buildFixtureManifest(dir);
    const fakeFetch = (async () => new Response('nope', { status: 404 })) as typeof globalThis.fetch;
    const resolver = new ModelResolver({
      manifest,
      cdnBase: 'https://cdn.nolanle.dev/models',
      cacheDir,
      fetch: fakeFetch,
    });
    await expect(resolver.ensure('real-esrgan-x4plus')).rejects.toThrowError(/MODEL_DOWNLOAD_FAILED|HTTP 404/);
  });

  it('fails closed on hash mismatch from the CDN', async () => {
    const manifest = await buildFixtureManifest(dir);
    const tampered = { ...manifest, models: manifest.models.map((m) => ({ ...m, sha256: 'ee'.repeat(32) })) };
    const bytes = buildUpscale4xOnnxBytes();
    const fakeFetch = (async () => new Response(bytes as unknown as BodyInit, { status: 200 })) as typeof globalThis.fetch;
    const resolver = new ModelResolver({
      manifest: tampered,
      cdnBase: 'https://cdn.nolanle.dev/models',
      cacheDir,
      fetch: fakeFetch,
    });
    await expect(resolver.ensure('real-esrgan-x4plus')).rejects.toThrowError(/downloaded sha256 != pinned/);
  });
});
