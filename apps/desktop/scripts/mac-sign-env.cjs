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
 * the release workflow maps APPLE_API_KEY_ISSUER -> APPLE_API_ISSUER when provided.
 */

const has = (value) => typeof value === 'string' && value.trim().length > 0;

function checkGroup(env, names, label) {
  const present = names.filter((name) => has(env[name]));
  if (present.length > 0 && present.length !== names.length) {
    const missing = names.filter((name) => !has(env[name]));
    throw new Error(
      `[mac-sign] Incomplete ${label} credentials: set ${names.join(', ')} together, or none. Missing: ${missing.join(', ')}`
    );
  }
  return present.length === names.length;
}

function getSigningMode(env = process.env) {
  checkGroup(env, ['CSC_LINK', 'CSC_KEY_PASSWORD'], 'certificate');
  if (has(env.CSC_LINK)) return 'cscLink';
  if (has(env.CSC_NAME) || env.CSC_IDENTITY_AUTO_DISCOVERY === 'true') return 'keychain';
  return null;
}

function getNotarizeMode(env = process.env) {
  const apiKey = checkGroup(env, ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'], 'App Store Connect API key');
  const appleId = checkGroup(env, ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'], 'Apple ID');
  if (apiKey) return 'apiKey';
  if (appleId) return 'appleId';
  if (has(env.APPLE_KEYCHAIN_PROFILE)) return 'keychainProfile';
  return null;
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
  getSigningMode,
  getNotarizeMode,
  describe,
  assertCiReadiness,
};
