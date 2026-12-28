// Build the desktop app for a named hub target (staging | prod) in a
// cross-platform way: sets NESTY_HUB_TARGET, clears any explicit
// NESTY_HUB_URL_BUILD override so the target is deterministic, then runs
// `npm run build` in this workspace.
import { spawnSync } from 'node:child_process';

const target = process.argv[2];
if (target !== 'staging' && target !== 'prod') {
  console.error('Usage: node scripts/build-target.mjs <staging|prod>');
  process.exit(1);
}

const env = { ...process.env, NESTY_HUB_TARGET: target };
delete env.NESTY_HUB_URL_BUILD;

const npmCli = process.env.npm_execpath;
const result = npmCli
  ? spawnSync(process.execPath, [npmCli, 'run', 'build'], { stdio: 'inherit', env })
  : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
      stdio: 'inherit',
      env,
    });

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
