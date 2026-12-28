import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  PROD_HUB_URL,
  STAGING_HUB_URL,
  hubHttpUrl,
  resolveBuildHubUrl,
  resolveRuntimeHubUrl,
} from '../apps/desktop/src/hub-config.js';
import { normalizeStoredConfig, type StoredConfig } from '../apps/desktop/shared/stored-config.js';

describe('resolveBuildHubUrl', () => {
  test('defaults to the production target', () => {
    expect(resolveBuildHubUrl({})).toBe(PROD_HUB_URL);
    expect(resolveBuildHubUrl({ NESTY_HUB_TARGET: '  ' })).toBe(PROD_HUB_URL);
  });

  test('staging target selects the staging hub', () => {
    expect(resolveBuildHubUrl({ NESTY_HUB_TARGET: 'staging' })).toBe(STAGING_HUB_URL);
    expect(resolveBuildHubUrl({ NESTY_HUB_TARGET: 'STAGING' })).toBe(STAGING_HUB_URL);
  });

  test('staging and prod builds resolve to different hub URLs', () => {
    const staging = resolveBuildHubUrl({ NESTY_HUB_TARGET: 'staging' });
    const prod = resolveBuildHubUrl({ NESTY_HUB_TARGET: 'prod' });
    expect(staging).not.toBe(prod);
    expect(staging).toBe('wss://api-pipelines.nolanle.dev/nest/ws');
  });

  test('explicit NESTY_HUB_URL_BUILD wins over the target', () => {
    expect(
      resolveBuildHubUrl({
        NESTY_HUB_TARGET: 'prod',
        NESTY_HUB_URL_BUILD: 'ws://127.0.0.1:9999/nest/ws',
      }),
    ).toBe('ws://127.0.0.1:9999/nest/ws');
  });

  test('unknown target throws', () => {
    expect(() => resolveBuildHubUrl({ NESTY_HUB_TARGET: 'qa' })).toThrow(/NESTY_HUB_TARGET/);
  });

  test('invalid explicit URL throws', () => {
    expect(() =>
      resolveBuildHubUrl({ NESTY_HUB_URL_BUILD: 'https://api-pipelines.nolanle.dev' }),
    ).toThrow(/ws:\/\/ or wss:\/\//);
  });
});

describe('BUILD_HUB_URL reads the env at module evaluation (build/test path)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  test('staging env bakes the staging URL', async () => {
    vi.resetModules();
    vi.stubEnv('NESTY_HUB_TARGET', 'staging');
    vi.stubEnv('NESTY_HUB_URL_BUILD', '');
    const mod = await import('../apps/desktop/src/hub-config.js');
    expect(mod.BUILD_HUB_URL).toBe(STAGING_HUB_URL);
  });

  test('prod env bakes the prod URL', async () => {
    vi.resetModules();
    vi.stubEnv('NESTY_HUB_TARGET', 'prod');
    vi.stubEnv('NESTY_HUB_URL_BUILD', '');
    const mod = await import('../apps/desktop/src/hub-config.js');
    expect(mod.BUILD_HUB_URL).toBe(PROD_HUB_URL);
  });
});

describe('resolveRuntimeHubUrl', () => {
  test('packaged builds always use the build-time URL', () => {
    expect(
      resolveRuntimeHubUrl({
        isPackaged: true,
        buildUrl: STAGING_HUB_URL,
        env: { NESTY_HUB_URL: 'ws://127.0.0.1:8080/nest/ws' },
      }),
    ).toBe(STAGING_HUB_URL);
  });

  test('unpackaged dev runs may override with a valid ws(s) URL', () => {
    expect(
      resolveRuntimeHubUrl({
        isPackaged: false,
        buildUrl: PROD_HUB_URL,
        env: { NESTY_HUB_URL: ' ws://127.0.0.1:8080/nest/ws ' },
      }),
    ).toBe('ws://127.0.0.1:8080/nest/ws');
  });

  test('unpackaged dev override must still be ws:// or wss://', () => {
    expect(() =>
      resolveRuntimeHubUrl({
        isPackaged: false,
        buildUrl: PROD_HUB_URL,
        env: { NESTY_HUB_URL: 'http://127.0.0.1:8080/nest/ws' },
      }),
    ).toThrow(/NESTY_HUB_URL/);
  });

  test('empty or missing dev override falls back to the build-time URL', () => {
    expect(
      resolveRuntimeHubUrl({ isPackaged: false, buildUrl: PROD_HUB_URL, env: {} }),
    ).toBe(PROD_HUB_URL);
    expect(
      resolveRuntimeHubUrl({
        isPackaged: false,
        buildUrl: PROD_HUB_URL,
        env: { NESTY_HUB_URL: '   ' },
      }),
    ).toBe(PROD_HUB_URL);
  });
});

describe('hubHttpUrl', () => {
  test('derives REST base from the same hub URL (wss→https, ws→http)', () => {
    expect(hubHttpUrl(STAGING_HUB_URL)).toBe('https://api-pipelines.nolanle.dev/nest/ws');
    expect(hubHttpUrl('ws://127.0.0.1:8080/nest/ws')).toBe('http://127.0.0.1:8080/nest/ws');
  });
});

describe('normalizeStoredConfig (legacy hubUrl migration)', () => {
  const defaults: StoredConfig = {
    name: 'Nest-default',
    slots: 2,
    enabledProviders: ['mock.echo', 'bg_remove'],
    tokenEnc: null,
  };

  test('drops a legacy persisted hubUrl and keeps other user fields', () => {
    const legacy = {
      hubUrl: 'ws://127.0.0.1:8080/nest/ws',
      name: 'Nest-old',
      slots: 4,
      enabledProviders: ['bg_remove'],
      tokenEnc: 'safe:abc',
    };
    const result = normalizeStoredConfig(legacy, defaults);
    expect(result).toEqual({
      name: 'Nest-old',
      slots: 4,
      enabledProviders: ['bg_remove'],
      tokenEnc: 'safe:abc',
    });
    expect('hubUrl' in result).toBe(false);
  });

  test('invalid / malformed persisted values fall back to defaults', () => {
    expect(normalizeStoredConfig(null, defaults)).toEqual(defaults);
    expect(
      normalizeStoredConfig(
        { name: 5, slots: '4', enabledProviders: ['ok', 7], tokenEnc: 123 },
        defaults,
      ),
    ).toEqual({
      name: 'Nest-default',
      slots: 2,
      enabledProviders: ['ok'],
      tokenEnc: null,
    });
  });
});
