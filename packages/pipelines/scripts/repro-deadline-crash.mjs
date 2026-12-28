#!/usr/bin/env node
/**
 * A/B repro for the exec_deadline crash (finding 1, nest-upgrade wave 27-12).
 *
 * One-liner run (from repo root, Node >= 23.6 — native .ts import):
 *
 *   node packages/pipelines/scripts/repro-deadline-crash.mjs
 *
 * Options: `--old-ref=144557f` (crash base), `--abort-after-ms=4000` (default —
 * hits the ISNet create-session/run window; u2netp runs faster, lower it to
 * 600–800) (abort moment — must land while the worker is inside a native
 * call), `--keep-tmp` (keep the temp dir for debugging).
 *
 * Scenario (replays the nest daemon's exact exec_deadline_exceeded path):
 * bg_remove runs real onnxruntime (u2netp, worker_threads) on a 640×640 noise
 * image; the task is aborted mid-native-call (sharp decode / session.run).
 *   - OLD build (--old-ref, `git archive` into a temp dir): abort →
 *     worker.terminate() inside a native call → Napi::Error → process crash
 *     (exit 134 / SIGABRT, core dumped).
 *   - NEW build (current tree): abort → cooperative cancel via postMessage,
 *     worker exits at a checkpoint → execute rejects cleanly, process
 *     survives (exit 0).
 *
 * Verdict printed at the end: exit 0 when old=crash + new=clean; exit 1 when
 * not reproduced (change --abort-after-ms, e.g. 300–800, and run again).
 * TEST-ONLY: no runtime code touched, no network, model + input all local.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);
const oldRef = args['old-ref'] ?? '144557f';
const abortAfterMs = Number(args['abort-after-ms'] ?? 4000);
const keepTmp = args['keep-tmp'] === true;

// Repo root derived from the script path as passed (argv[1]) — matches the
// "run from repo root" usage in the header. `import.meta.url` is not reliable
// in every runtime (loader/sandbox may override the URL).
const scriptDir = path.dirname(path.resolve(process.cwd(), process.argv[1] ?? '.'));
const root = path.resolve(scriptDir, '../../..');
if (!existsSync(path.join(root, 'package.json'))) {
  console.error('[repro] ERROR: run from repo root: `node packages/pipelines/scripts/repro-deadline-crash.mjs`');
  process.exit(1);
}

const require = createRequire(pathToFileURL(path.join(root, 'package.json')));
const sharp = require('sharp');

const tmp = mkdtempSync(path.join(tmpdir(), 'nesty-repro-deadline-'));
const oldDir = path.join(tmp, 'old');
mkdirSync(oldDir, { recursive: true });

function cleanup(code) {
  if (!keepTmp) rmSync(tmp, { recursive: true, force: true });
  else console.log(`[repro] tmp kept: ${tmp}`);
  process.exit(code);
}

console.log(`[repro] old-ref=${oldRef} abort-after=${abortAfterMs}ms tmp=${tmp}`);

// Early guard: the script needs git (for git archive of the old build) — fail
// clearly instead of an ENOENT stack.
try {
  execFileSync('git', ['--version'], { stdio: 'pipe' });
} catch {
  console.error('[repro] ERROR: git not found in PATH — the script uses `git archive` to fetch the old build.');
  cleanup(1);
}

// OLD build: git archive the src tree into tmp (never touches the repo's
// worktree/state).
let archiveBuf;
try {
  archiveBuf = execFileSync('git', ['archive', oldRef, 'packages/pipelines/src'], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (e) {
  console.error(`[repro] git archive failed: code=${e.code} errno=${e.errno} path=${e.path} cwd=${e.spawnargs?.join(' ')}`);
  throw e;
}
execFileSync('tar', ['-x', '-C', oldDir], { cwd: root, input: archiveBuf });
// node_modules resolves from files under tmp → symlink to the repo's
// node_modules.
symlinkSync(path.join(root, 'node_modules'), path.join(oldDir, 'node_modules'), 'dir');

// Input: 640×640 noise PNG — decode is heavy enough for a ~500ms abort to
// land inside a native call.
const pngPath = path.join(tmp, 'noise.png');
const noise = Buffer.alloc(640 * 640 * 3);
for (let i = 0; i < noise.length; i++) noise[i] = (i * 7919) & 0xff;
await sharp(noise, { raw: { width: 640, height: 640, channels: 3 } }).png().toFile(pngPath);

// Model: use ISNet (177 MB, session.run ~10s on a 4-core CPU — the model that
// actually crashed on staging) when present under infrastructure/.local/models;
// fall back to the small u2netp in the tree (run ~1.3s — --abort-after-ms must
// land inside the run window).
const isnetPath = '/home/admin/source/infrastructure/nest/.local/models/isnet-general-use.onnx';
const useIsnet = existsSync(isnetPath);
const modelPath = useIsnet ? isnetPath : path.join(root, 'packages/bg-remove/models/u2netp.onnx');
const modelId = useIsnet ? 'isnet-general-use' : 'u2netp';
const modelSize = useIsnet ? 1024 : 320;

const scenarioPath = path.join(tmp, 'scenario.mjs');
writeFileSync(
  scenarioPath,
  `import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [buildRoot, modelPath, pngPath, workDir, abortAfterMs, modelId, modelSizeNum] = process.argv.slice(2);
const modelSize = Number(modelSizeNum);
const { createBgRemoveProvider } = await import(
  pathToFileURL(path.join(buildRoot, 'packages/pipelines/src/bg-remove.ts'))
);
const { ModelResolver } = await import(
  pathToFileURL(path.join(buildRoot, 'packages/pipelines/src/manifest.ts'))
);

const modelBytes = readFileSync(modelPath);
const modelSha = createHash('sha256').update(modelBytes).digest('hex');
const pngBytes = statSync(pngPath).size;
const pngSha = createHash('sha256').update(readFileSync(pngPath)).digest('hex');

const manifest = {
  manifest_version: 1,
  models: [{
    id: modelId, pipeline: 'bg_remove', version: 'repro',
    sha256: modelSha, bytes: modelBytes.length,
    file: path.basename(modelPath), upstream_source: 'local-repro',
    status: 'pinned', config: { input_size: modelSize },
  }],
};
const resolver = new ModelResolver({ manifest, localDir: path.dirname(modelPath), cdnBase: null });
const provider = createBgRemoveProvider({ resolver, modelId, modelSize });

const controller = new AbortController();
const timer = setTimeout(
  () => controller.abort(new DOMException('exec_deadline_exceeded', 'AbortError')),
  Number(abortAfterMs),
);
mkdirSync(workDir, { recursive: true });
const ctx = {
  taskId: 'repro-deadline', capabilityId: 'bg_remove', contractVersion: '1', params: {},
  inputs: [{ name: 'photo.png', path: pngPath, bytes: pngBytes, sha256: pngSha }],
  workDir, signal: controller.signal, deadlineAt: Date.now() + 600_000,
};

try {
  const result = await provider.execute(ctx);
  console.log('[repro] UNEXPECTED: execute resolved (no abort seen):', JSON.stringify(result.metrics ?? {}));
  process.exit(3);
} catch (err) {
  clearTimeout(timer);
  console.log('[repro] clean reject:', err?.name, '-', err?.message);
  // NO process.exit() — the worker may still be inside session.run (a valid
  // zombie window the real daemon also has). The daemon survives because
  // WSS/timers keep the event loop alive — mock that here: wait for the
  // zombie worker to exit at its checkpoint (poll getActiveResourcesInfo),
  // then let the process exit naturally. process.exit() or an empty event
  // loop mid-native-call would both crash Napi (contaminating the scenario).
  const iv = setInterval(() => {
    const resources = process.getActiveResourcesInfo();
    if (!resources.includes('Worker')) {
      clearInterval(iv);
      console.log('[repro] worker exited cleanly at checkpoint');
      // Keep the process alive for 20 more seconds (the real daemon doesn't
      // exit immediately either) — let the ORT threadpool/destructor flush
      // before the process ends.
      setTimeout(() => {
        console.log('[repro] ORT flushed — process exits naturally');
      }, 20_000);
    }
  }, 500);
}
`,
);

function runScenario(buildRoot, label, abortMs) {
  return new Promise((resolve) => {
    // tsx (repo dev dep): imports plain .ts and remaps the `.js` specifier →
    // `.ts` that the TS code uses (Node strip-types does not rewrite
    // specifiers).
    const tsxBin = path.join(root, 'node_modules', '.bin', 'tsx');
    const child = spawn(
      tsxBin,
      [scenarioPath, buildRoot, modelPath, pngPath, path.join(tmp, `work-${label}`), String(abortMs), modelId, String(modelSize)],
      { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    // isnet: create session + run ~15s on 4 cores — 120s watchdog for headroom.
    const killTimer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('close', (code, signal) => {
      clearTimeout(killTimer);
      console.log(`\n[repro] ---- build ${label} (abort=${abortMs}ms) ----`);
      console.log(out.trim());
      console.log(`[repro] exit=${code ?? 'null'} signal=${signal ?? 'none'}`);
      resolve({ code, signal, out });
    });
  });
}

const crashedNapi = (r) => r.out.includes('Napi::Error') && r.code !== 0;
const cleanRun = (r) => r.code === 0 && !r.out.includes('Napi::Error') && r.out.includes('clean reject');

// Timing is machine-speed sensitive (ORT load/create/run varies between runs) —
// auto-tune: try the timing sequence on the OLD build until the Napi crash is
// hit, then reuse the EXACT winning timing for the new build (A/B under
// identical conditions).
const timings = [abortAfterMs, 6000, 2500, 8000, 3500];
let oldRes = null;
let winTiming = null;
for (const t of [...new Set(timings)]) {
  oldRes = await runScenario(oldDir, 'OLD (git archive)', t);
  if (crashedNapi(oldRes)) { winTiming = t; break; }
  console.log(`[repro] timing ${t}ms did not hit the crash — trying next…`);
}

const newRes = winTiming !== null
  ? await runScenario(root, 'NEW (tree)', winTiming)
  : null;

const oldCrashed = oldRes !== null && crashedNapi(oldRes);
const newClean = newRes !== null && cleanRun(newRes);

console.log('\n[repro] ===== VERDICT =====');
if (oldCrashed && newClean) {
  console.log('[repro] REPRO OK — old build: Napi::Error crash (std::terminate) reproduced; new build: clean cooperative cancel, process survives.');
  cleanup(0);
} else {
  console.log('[repro] DID NOT reproduce the intended scenario:');
  console.log(`[repro]   old (expected Napi::Error + crash): exit=${oldRes.code} signal=${oldRes.signal}`);
  console.log(`[repro]   new (expected 0 + clean reject):     exit=${newRes.code} signal=${newRes.signal}`);
  console.log('[repro] The script already tried its auto-tune timing sequence — if it still misses, run again (machine speed varies) or inspect the per-attempt timing output.');
  cleanup(1);
}
