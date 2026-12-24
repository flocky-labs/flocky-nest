'use strict';

/**
 * electron-builder afterSign hook: verify that a signed macOS build really carries
 * a Developer ID signature and (when notarization is configured) a stapled ticket.
 * electron-builder only fires afterSign when signing actually happened.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { getSigningMode, getNotarizeMode } = require('./mac-sign-env.cjs');

function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (!getSigningMode()) {
    console.log('[mac-sign] Unsigned build — afterSign verification skipped.');
    return;
  }

  const appOutDir = context.appOutDir;
  const apps = fs.readdirSync(appOutDir)
    .filter((name) => name.endsWith('.app'))
    .map((name) => path.join(appOutDir, name));
  const expected = context.packager && context.packager.appInfo
    ? context.packager.appInfo.productFilename
    : undefined;
  const appPath = apps.length === 1
    ? apps[0]
    : apps.find((candidate) => expected && path.basename(candidate) === `${expected}.app`);
  if (!appPath) {
    throw new Error(
      `[mac-sign] Expected ${expected ? `${expected}.app` : 'a single .app'} in ${appOutDir}, found: ${apps.join(', ') || 'none'}`
    );
  }

  console.log(`[mac-sign] Verifying Developer ID signature: ${appPath}`);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  const signInfo = run('/usr/bin/codesign', ['-dvv', appPath]);
  if (!/Authority=Developer ID Application:/.test(signInfo)) {
    throw new Error('[mac-sign] Signed app is missing a "Developer ID Application" certificate authority');
  }

  const notarize = getNotarizeMode();
  if (notarize) {
    console.log(`[mac-sign] Verifying stapled notarization ticket (${notarize})`);
    run('/usr/bin/xcrun', ['stapler', 'validate', appPath]);
    try {
      const assessment = run('/usr/bin/spctl', ['--assess', '--type', 'execute', '-vv', appPath]);
      console.log(`[mac-sign] spctl assessment: ${assessment.trim()}`);
    } catch (error) {
      // Advisory only: Gatekeeper policy can differ between macOS runner versions.
      console.warn(`[mac-sign] spctl assessment warning: ${String(error.stderr || error.message).trim()}`);
    }
  }

  console.log(`[mac-sign] Verification PASS (signed${notarize ? ' + notarized' : ''}).`);
};
