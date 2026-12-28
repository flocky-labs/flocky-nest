/**
 * Persisted desktop user config. The hub URL is intentionally absent: it is a
 * build-time value (see apps/desktop/src/hub-config.ts), never read from or
 * written to disk. Older config files that still contain `hubUrl` are accepted
 * and that legacy field is ignored on load.
 */
export interface StoredConfig {
  name: string;
  slots: number;
  enabledProviders: string[];
  tokenEnc: string | null;
}

/** Build a safe config from untrusted persisted JSON + defaults, dropping legacy fields. */
export function normalizeStoredConfig(raw: unknown, defaults: StoredConfig): StoredConfig {
  if (typeof raw !== 'object' || raw === null) return { ...defaults };
  const record = raw as Record<string, unknown>;
  const rawProviders = record.enabledProviders;
  return {
    name: typeof record.name === 'string' ? record.name : defaults.name,
    slots: typeof record.slots === 'number' ? record.slots : defaults.slots,
    enabledProviders: Array.isArray(rawProviders)
      ? rawProviders.filter((id): id is string => typeof id === 'string')
      : [...defaults.enabledProviders],
    tokenEnc: typeof record.tokenEnc === 'string' ? record.tokenEnc : null,
  };
}
