'use strict';

/**
 * electron-builder parent config for macOS signing + notarization.
 * Loaded via `build.extends: "file:scripts/mac-sign.cjs"` in apps/desktop/package.json.
 * Evaluated at build time from env so unsigned builds stay green without secrets.
 */

const path = require('node:path');
const { getSigningMode, getNotarizeMode, materializeApiKeyFile } = require('./mac-sign-env.cjs');

module.exports = () => {
  const signing = getSigningMode();
  const notarize = signing ? getNotarizeMode() : null;
  const mac = {
    // Electron + native addons (onnxruntime-node) need the standard electron-builder entitlements.
    hardenedRuntime: true,
  };

  if (process.env.CSC_NAME) {
    // Explicit "Developer ID Application: <Team Name> (<TEAM_ID>)" identity.
    mac.identity = process.env.CSC_NAME.trim();
  }

  if (!signing) {
    mac.identity = null;
    mac.notarize = false;
    console.log('[mac-sign] No signing secrets found — building unsigned DMG.');
    return { mac };
  }

  if (process.env.FLOCKY_MAC_REQUIRE_NOTARIZE === '1' && !notarize) {
    throw new Error(
      '[mac-sign] FLOCKY_MAC_REQUIRE_NOTARIZE=1 but no notarization credentials were found. ' +
        'Set APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (or the Apple ID / keychain profile trio).'
    );
  }

  // @electron/notarize 2.5.0 requires a .p8 file path, so convert the secret
  // (base64 / raw PEM) into a 0600 temp file before electron-builder reads env.
  materializeApiKeyFile();

  mac.notarize = Boolean(notarize);
  console.log(`[mac-sign] Signing enabled (${signing}); notarize=${notarize || 'disabled'}.`);
  return {
    mac,
    // post-sign verification gate (runs only when signing succeeded).
    afterSign: path.join(__dirname, 'after-sign.cjs'),
  };
};
