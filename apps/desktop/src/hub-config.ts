/**
 * Build-time hub configuration for the Nesty desktop app.
 *
 * The build scripts resolve the URL through `resolveBuildHubUrl(process.env)`
 * and inject the literal as `__NESTY_BUILD_HUB_URL__` into both the renderer
 * (Vite `define`) and the Electron main bundle (esbuild `define`). In
 * Node-based tests/scripts without injection, the same env vars are read from
 * `process.env` at module evaluation.
 *
 * Selection order:
 *   1. `NESTY_HUB_URL_BUILD` — explicit ws:// or wss:// endpoint.
 *   2. `NESTY_HUB_TARGET=staging|prod` — defaults to `prod`.
 *
 * Unpackaged (dev) Electron runs may override the baked value with
 * `NESTY_HUB_URL`. Packaged builds always use the baked value.
 */

export type HubTarget = 'staging' | 'prod';

/**
 * Staging hub — stack RETIRED 2026-12-27 (tunnel api-pipelines.nolanle.dev now 502,
 * see infrastructure README "pipelines"). Kept only so `NESTY_HUB_TARGET=staging`
 * stays deterministic; until a staging stack exists again, a staging build should
 * pass an explicit `NESTY_HUB_URL_BUILD` instead.
 */
export const STAGING_HUB_URL = 'wss://api-pipelines.nolanle.dev/nest/ws';

/**
 * Production hub — `api-flocky.nolanle.dev` is the only API domain (Nolan 24-12);
 * the WSS endpoint `/nest/ws` is LIVE there (infrastructure README "hub", and the
 * repo's own e2e `tests/e2e/regression.hub.test.ts` uses the same default).
 */
export const PROD_HUB_URL = 'wss://api-flocky.nolanle.dev/nest/ws';

export const DEFAULT_HUB_TARGET: HubTarget = 'prod';

export interface BuildHubEnv {
  NESTY_HUB_TARGET?: string;
  NESTY_HUB_URL_BUILD?: string;
  /** Dev-only runtime override (unpackaged Electron runs). */
  NESTY_HUB_URL?: string;
}

declare const __NESTY_BUILD_HUB_URL__: string | undefined;

export function assertHubUrl(value: string, source: string): string {
  const trimmed = value.trim();
  if (!/^wss?:\/\//i.test(trimmed)) {
    throw new Error(`${source} must start with ws:// or wss:// (got "${value}")`);
  }
  return trimmed;
}

/** Resolve the hub URL baked into a build from its environment. */
export function resolveBuildHubUrl(env: BuildHubEnv = {}): string {
  const explicit = env.NESTY_HUB_URL_BUILD?.trim();
  if (explicit) return assertHubUrl(explicit, 'NESTY_HUB_URL_BUILD');

  const target = env.NESTY_HUB_TARGET?.trim().toLowerCase() || DEFAULT_HUB_TARGET;
  if (target === 'staging') return STAGING_HUB_URL;
  if (target === 'prod') return PROD_HUB_URL;
  throw new Error(`Unknown NESTY_HUB_TARGET "${env.NESTY_HUB_TARGET}" (expected "staging" or "prod")`);
}

export const BUILD_HUB_URL: string =
  typeof __NESTY_BUILD_HUB_URL__ === 'string'
    ? __NESTY_BUILD_HUB_URL__
    : resolveBuildHubUrl(
        typeof process !== 'undefined'
          ? {
              NESTY_HUB_TARGET: process.env.NESTY_HUB_TARGET,
              NESTY_HUB_URL_BUILD: process.env.NESTY_HUB_URL_BUILD,
            }
          : {},
      );

/**
 * Effective runtime hub URL for the main process. Only unpackaged dev runs
 * may override the build-time value via `NESTY_HUB_URL`; the override still
 * has to be a valid ws:// or wss:// URL.
 */
export function resolveRuntimeHubUrl(options: {
  isPackaged: boolean;
  env?: BuildHubEnv;
  buildUrl?: string;
}): string {
  const buildUrl = options.buildUrl ?? BUILD_HUB_URL;
  if (!options.isPackaged) {
    const override = options.env?.NESTY_HUB_URL?.trim();
    if (override) return assertHubUrl(override, 'NESTY_HUB_URL');
  }
  return buildUrl;
}

/** Derive the REST base URL from the same wired hub URL (ws→http, wss→https). */
export function hubHttpUrl(wsUrl: string): string {
  return assertHubUrl(wsUrl, 'Hub URL').replace(/^ws/i, 'http');
}
