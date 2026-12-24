'use strict';

/**
 * Single source of truth for macOS code-signing / notarization credential detection.
 *
 * electron-builder reads:
 *   - CSC_LINK, CSC_KEY_PASSWORD, CSC_NAME, CSC_IDENTITY_AUTO_DISCOVERY for signing
 *   - APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER (App Store Connect API key, preferred)
 *     or APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
 *     or APPLE_KEYCHAIN_PROFILE for `notarytool` notarization
 *
 * Note: electron-builder expects APPLE_API_ISSUER (not APPLE_API_KEY_ISSUER);
 * both names are accepted here, and syncEnv() normalizes them for local builds too.
 * APPLE_API_KEY is supplied as base64 of the .p8 (or raw PEM / existing file path)
 * and materializeApiKeyFile() converts it to a 0600 temp file path for notarytool.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PEM_HEADER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const tempEntries = [];

const has = (value) => typeof value === 'string' && value.trim().length > 0;

function checkGroup(env, names, label, hint = '') {
  const present = names.filter((name) => has(env[name]));
  if (present.length > 0 && present.length !== names.length) {
    const missing = names.filter((name) => !has(env[name]));
    throw new Error(
      `[mac-sign] Incomplete ${label} credentials: set ${names.join(', ')} together, or none. Missing: ${missing.join(', ')}${hint}`
    );
  }
  return present.length === names.length;
}

function syncEnv(env = process.env) {
  if (!has(env.APPLE_API_ISSUER) && has(env.APPLE_API_KEY_ISSUER)) {
    env.APPLE_API_ISSUER = env.APPLE_API_KEY_ISSUER.trim();
  }
}

function getSigningMode(env = process.env) {
  checkGroup(env, ['CSC_LINK', 'CSC_KEY_PASSWORD'], 'certificate');
  if (has(env.CSC_LINK)) return 'cscLink';
  if (has(env.CSC_NAME) || env.CSC_IDENTITY_AUTO_DISCOVERY === 'true') return 'keychain';
  return null;
}

function getNotarizeMode(env = process.env) {
  const normalized = { ...env, APPLE_API_ISSUER: env.APPLE_API_ISSUER || env.APPLE_API_KEY_ISSUER };
  const apiKey = checkGroup(
    normalized,
    ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'],
    'App Store Connect API key',
    ' (APPLE_API_KEY_ISSUER is accepted as an alias for APPLE_API_ISSUER)'
  );
  const appleId = checkGroup(env, ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'], 'Apple ID');
  if (apiKey) return 'apiKey';
  if (appleId) return 'appleId';
  if (has(env.APPLE_KEYCHAIN_PROFILE)) return 'keychainProfile';
  return null;
}

function decodeApiKeyContent(raw) {
  const trimmed = raw.trim();
  if (PEM_HEADER.test(trimmed)) {
    return trimmed.endsWith('\n') ? trimmed : `${trimmed}\n`;
  }
  let pem = '';
  try {
    pem = Buffer.from(trimmed, 'base64').toString('utf8').trim();
  } catch {
    pem = '';
  }
  if (!PEM_HEADER.test(pem)) {
    throw new Error(
      '[mac-sign] APPLE_API_KEY is neither an existing .p8 file path, raw PEM, nor base64 of a .p8 file. ' +
        'Set it to `base64 -i AuthKey_<KEY_ID>.p8 | tr -d "\\n"` (recommended), raw PEM, or a path to an existing .p8 key.'
    );
  }
  return `${pem}\n`;
}

function cleanupTempFiles() {
  while (tempEntries.length > 0) {
    const { dir, filePath } = tempEntries.pop();
    try {
      fs.unlinkSync(filePath);
    } catch {
      // best-effort cleanup
    }
    try {
      fs.rmdirSync(dir);
    } catch {
      // best-effort cleanup
    }
  }
}

process.once('exit', cleanupTempFiles);

/**
 * @electron/notarize 2.5.0 expects appleApiKey to be a FILE PATH to the .p8,
 * not its contents. Materialize base64/raw PEM into a 0600 temp file and point
 * process.env.APPLE_API_KEY at it. Idempotent when called again in the same process.
 */
function materializeApiKeyFile(env = process.env) {
  syncEnv(env);
  if (getNotarizeMode(env) !== 'apiKey') return null;

  const value = env.APPLE_API_KEY.trim();
  if (fs.existsSync(value) && fs.statSync(value).isFile()) {
    env.APPLE_API_KEY = value;
    return value;
  }

  const pem = decodeApiKeyContent(value);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flocky-notary-'));
  fs.chmodSync(dir, 0o700);
  const keyId = String(env.APPLE_API_KEY_ID || '').replace(/[^A-Za-z0-9._-]/g, '');
  const filePath = path.join(dir, `AuthKey_${keyId || 'api'}.p8`);
  fs.writeFileSync(filePath, pem, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
  tempEntries.push({ dir, filePath });
  env.APPLE_API_KEY = filePath;
  console.log(`[mac-sign] Materialized App Store Connect API key at ${filePath} (0600) for notarytool`);
  return filePath;
}

function describe(env = process.env) {
  const signing = getSigningMode(env);
  const notarize = signing ? getNotarizeMode(env) : null;
  return {
    signing,
    notarize,
    requireNotarize: env.FLOCKY_MAC_REQUIRE_NOTARIZE === '1',
  };
}

function assertCiReadiness(env = process.env) {
  const mode = describe(env);
  if (mode.signing && mode.requireNotarize && !mode.notarize) {
    throw new Error(
      '[mac-sign] Signing secrets are configured but notarization credentials are missing. ' +
        'Provide APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (or APPLE_API_KEY_ISSUER), ' +
        'or APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or APPLE_KEYCHAIN_PROFILE.'
    );
  }
  if (mode.signing) {
    console.log(`[mac-sign] CI mode: signing=${mode.signing}, notarize=${mode.notarize || 'disabled'}`);
  } else {
    console.log('[mac-sign] CI mode: unsigned (no signing secrets) — Gatekeeper xattr workaround applies');
  }
  return mode;
}

if (require.main === module) {
  if (process.argv.includes('--check-ci')) {
    assertCiReadiness();
  } else {
    console.log(JSON.stringify(describe()));
  }
}

module.exports = {
  checkGroup,
  syncEnv,
  getSigningMode,
  getNotarizeMode,
  decodeApiKeyContent,
  materializeApiKeyFile,
  cleanupTempFiles,
  describe,
  assertCiReadiness,
};
