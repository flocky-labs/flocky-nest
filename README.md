# Flocky Nest

**Flocky Nest** is the Nest application running on a client machine: it opens an **outbound WSS** connection to `flocky-hub` (Flock Gateway), advertises its local capabilities, receives `task_offer` → sends `bid` → gets `task_assign` → downloads the input, verifies `sha256`, runs the tool, PUTs the result to a presigned URL → sends `result_ready` → waits for `task_settled` and cleans up temporary data.

Flocky Nest implements the contract in **doc 07 — Nest Connection Interface** (v0.2) of the Flock documentation set, along with the constraints from doc 04 (Nest & capability catalog) and doc 08 (Phase 3 — Nest daemon/SDK).

> Status: **v0.2.0 — protocol foundation + CLI + desktop + pipelines workers**. `@nesty/pipelines` ships real ONNX workers for the Nest pipelines catalog (doc 11 §11): `bg_remove` (ISNet) and `upscale_2x`/`upscale_4x` (Real-ESRGAN), with sha256-pinned model manifests verified before load. Production model pinning waits on the `flocky-models` bucket + CDN; signed/notarized macOS release packaging is tracked in [docs/lo-trinh.md](docs/lo-trinh.md) and [macOS code signing & notarization](#macos-code-signing--notarization).

---

## Components

| Directory | Package | Role |
|---|---|---|
| `packages/protocol` | `@nesty/protocol` | Envelope, 15 bidirectional message types, runtime-validating codec, task lifecycle state machine (doc 07 §5–§6) |
| `packages/nest-client` | `@nesty/nest-client` | `NestClient` — daemon logic: connection, handshake, heartbeat, backoff, bid, upload/download, slot management, cleanup; `CapabilityProvider` interface and `mock.echo` sample provider |
| `packages/pipelines` | `@nesty/pipelines` | Pipelines workers (doc 11 §11): `bg_remove` ISNet + `upscale_2x`/`upscale_4x` Real-ESRGAN on `onnxruntime-node` in worker threads; sha256-pinned model manifest (local dir or CDN download), verify-before-load; fixture models for dev/E2E |
| `apps/cli` | `@nesty/cli` | `nesty run` — headless daemon for macOS / Linux / Windows |
| `apps/desktop` | `@nesty/desktop` | Electron + React + Tailwind control window: connection status, nest slots, exposed capabilities, session log |

Stack: TypeScript (ESM, Node ≥ 22.12 — 24 recommended), npm workspaces, `tsc` build, `vitest` tests, Vite 8 + React 19 + Tailwind 4 + Electron for the desktop app.

## Quick start

```bash
git clone https://github.com/flocky-labs/flocky-nest.git
cd flocky-nest
npm install            # add --include=dev if your npm omits dev dependencies
npm run build          # protocol → nest-client → cli
npm test               # 123 tests: codec, state machine, backoff, connection, task lifecycle, manifest + pipelines workers
```

### Run the CLI

```bash
npm run cli -- run \
  --hub ws://127.0.0.1:8080/nest/ws \
  --token fkn_... \
  --name Nest-01 \
  --workdir ~/.nesty/work \
  --provider mock.echo
```

Or use environment variables (see `.env.example`): `NESTY_HUB_URL`, `NESTY_TOKEN`, `NESTY_NEST_NAME`, `NESTY_WORK_DIR`, `NESTY_MAX_SLOTS`, `NESTY_PROVIDERS`. The CLI does not read `.env` automatically; load it with Node's flag:

```bash
cp .env.example .env   # fill in NESTY_TOKEN, NESTY_HUB_URL…
npm run build && node --env-file=.env apps/cli/dist/index.js run
```

- `--provider` can be repeated. Beyond `mock.echo` (flow testing only), the real pipelines providers are:
  - `pipelines` — exposes all three Nest pipelines capabilities (`bg_remove` + `upscale_2x` + `upscale_4x`) from `@nesty/pipelines`.
  - `upscale_2x` / `upscale_4x` — a single upscale capability each.
  - Model source precedence: `--models-cdn <url>` (fetch `manifest.json` + sha256-verified downloads into `~/.nesty/models`, doc 11 §11) → `--models-dir <dir>` (local `manifest.json` + files) → `--fixtures` (in-repo fixture models with real hashes, dev/E2E only). Env fallbacks: `NESTY_MODELS_CDN`, `NESTY_MODELS_DIR`. Without production models pinned, `bg_remove` (u2netp placeholder, `--model <path>`) is still available.
- After building: `node apps/cli/dist/index.js run ...`, or `npm link -w @nesty/cli` and call `nesty`.
- `SIGINT`/`SIGTERM` → sends `bye`, cancels in-flight tasks, removes temporary input, then exits.

### Run the desktop app

```bash
npm run dev:desktop                      # mock UI in the browser (Vite, no Electron needed)
npm run build:desktop                    # prod target: typecheck + renderer + main/preload
npm run build:desktop:staging            # staging target
npm run build:desktop:prod               # explicit prod target
NESTY_DEV_URL=http://localhost:5173 npm run start -w @nesty/desktop   # Electron against Vite dev server
npm run start -w @nesty/desktop          # Electron using the built renderer
```

Desktop hub URL (build-time, not editable in the UI):

- `NESTY_HUB_TARGET=prod` (default) → `wss://api-flocky.fiotech.org/nest/ws` (the only API domain since the 2026-12-31 fiotech.org migration; `PROD_HUB_URL` in `apps/desktop/src/hub-config.ts`). `NESTY_HUB_TARGET=staging` → `wss://api-pipelines.nolanle.dev/nest/ws`, whose stack was RETIRED 2026-12-27 — until a staging stack exists again, stage a build with an explicit `NESTY_HUB_URL_BUILD` instead.
- `NESTY_HUB_URL_BUILD=wss://…` overrides the target for a custom build. The resolved URL is baked into the renderer and Electron main bundles by `vite.config.ts` / `scripts/build-electron.ts`.
- Unpackaged dev runs (`!app.isPackaged`) may override the baked value at runtime with `NESTY_HUB_URL` (`ws://` or `wss://` validated). Packaged builds ignore it.
- The UI only displays the hub URL read-only; old `hubUrl` values in a persisted user config are ignored, and earnings/jobs derive their REST base URL from the same build-time hub URL (`ws→http`).
- The CLI keeps its own `--hub` / `NESTY_HUB_URL` override defaulting to `ws://127.0.0.1:8080/nest/ws` (dev channel, unchanged).

Notes:

- `npm install` downloads the Electron binary (~100 MB) in postinstall. On machines that only build/typecheck, set `ELECTRON_SKIP_BINARY_DOWNLOAD=1`.
- Desktop tokens are encrypted via `safeStorage` (OS keychain/secret service) when available; if the OS has no keychain, Nesty stores the token as obscured Base64 and says so explicitly in the source — see [docs/lo-truong.md](docs/lo-truong.md) M2.
- In browser mode (`npm run dev:desktop`), `src/bridge.ts` supplies sample data for previewing the UI; all real connections go through the Electron main process.

## What Nest does in a task

```
hub ──task_offer──► Nest: free slot? capability? contract matches? input within limits?
                     └─► send bid {est_wait_ms, est_exec_ms, model_variant, slot} within bid_deadline_ms
hub ──task_assign──► download input via presigned URL → verify bytes + sha256 (fail → INPUT_CORRUPT, abort)
                     └─► write to <workdir>/<task_id>/inputs/ → run provider.execute()
                     └─► PUT output to upload_urls.result (retry 3× on network/5xx)
                     └─► send result_ready {output{url,bytes,sha256}, metrics, self_check}
hub ──task_settled──► record outcome → delete task directory (input + output) → release slot
```

Per doc 07:

- **Two-stage racing**: `bid` is only metadata estimation and costs no compute; only `execute()` after `task_assign` consumes compute.
- **No public IP / open ports**: every connection is outbound (WSS + HTTPS to presigned URLs).
- **Heartbeat**: `ping` every 20 s with `free_slots`; silence ≥ 60 s closes and reconnects with backoff 1 s → 2 s → 4 s … capped at 60 s, ±20% jitter.
- **Reconnect**: reuses the same token; `task_sync` reports which tasks are still `active` — tasks that are no longer active are cancelled and cleaned up immediately.
- **Integrity & privacy**: `sha256` verification is mandatory for every input; input is deleted after `settled` or `aborted`, file contents are never logged.
- **Capability**: `capability_sync` requests a new contract → Nest drops capabilities that no longer match and sends `capability_update`; enabling/disabling a provider while online also sends `capability_update`.

For every message, the state machine and open doc questions (plus Nest's assumptions): [docs/giao-thuc-nest.md](docs/giao-thuc-nest.md).

## Repository layout

```
packages/
  protocol/        @nesty/protocol     envelope, messages, codec, task-state + tests
  nest-client/     @nesty/nest-client  NestClient, provider interface, mock.echo, backoff, sha256 + tests
  pipelines/       @nesty/pipelines    bg_remove/upscale ONNX workers + sha256-pinned manifest + tests
apps/
  cli/             @nesty/cli          nesty run (parseArgs, hardware detect, log)
  desktop/         @nesty/desktop      Electron main/preload (safe IPC) + React renderer
docs/
  kien-truc.md         architecture & data flow
  giao-thuc-nest.md    protocol contract implemented by Nest + open questions
  lo-truong.md         milestones M0 → M3
```

## Writing a real capability provider

```ts
import type { CapabilityProvider } from '@nesty/nest-client';

export const bgRemove: CapabilityProvider = {
  capabilityId: 'bg_remove',
  contractVersion: '1.0',
  tools: [{ name: 'rembg', version: '2.0.57', models: ['isnet'] }],
  accepts: { input_max_mb: 25, formats: ['png', 'jpg', 'webp'] },
  estimate: ({ offer, freeSlots }) => ({
    est_wait_ms: freeSlots > 0 ? 0 : 5_000,
    est_exec_ms: 3_500,
    model_variant: typeof offer.params.model === 'string' ? offer.params.model : 'isnet',
  }),
  async execute(ctx) {
    // 1. Read ctx.inputs[i].path (sha256 already verified), ctx.params, honor ctx.signal / ctx.deadlineAt.
    // 2. Run the tool in an isolated process/container — see doc 07 §8.
    // 3. Return { output: { data: Uint8Array, filename, contentType }, metrics, selfCheck }.
    throw new Error('not implemented');
  },
};
```

`estimate()` must be fast and consume no compute (doc 07 §5). `execute()` receives an `AbortSignal` — when `exec_deadline_ms` expires or the hub sends `task_cancel`, Nest aborts and does not send `result_ready`.

## macOS code signing & notarization

### Why unsigned builds show "damaged"

The v0.1.1 macOS DMG (arm64-only) is **unsigned**. After downloading through a browser, macOS attaches `com.apple.quarantine`; Gatekeeper on macOS Sequoia+ reports *"Flocky Nest is damaged and can't be opened"* for unsigned apps instead of the older *"unidentified developer"* dialog. The DMG itself is intact.

The long-term fix is **Developer ID Application signing + `notarytool` notarization with ticket stapling** in the release pipeline (`.github/workflows/release-macos.yml`, driven by `apps/desktop/scripts/mac-sign.cjs`, `mac-sign-env.cjs` and `after-sign.cjs`).

Chosen method: **App Store Connect API key** (`notarytool` with `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`). `@electron/notarize` requires `APPLE_API_KEY` to be a **path** to the `.p8` key, so `mac-sign-env.cjs` decodes the secret (base64 or raw PEM) into a `0600` temp file and exports the path for electron-builder. Fallbacks supported by electron-builder: Apple ID + app-specific password + team ID, or a stored `notarytool` keychain profile. Note that electron-builder expects `APPLE_API_ISSUER`; both `APPLE_API_ISSUER` and `APPLE_API_KEY_ISSUER` are accepted.

### CI behavior

| Secrets configured | Result |
|---|---|
| None (current state) | Unsigned DMG, build stays green; release notes keep the Gatekeeper workaround |
| Complete set below | Signed with Developer ID, notarized via `notarytool`, ticket stapled, verified by `codesign --verify --deep --strict` and `xcrun stapler validate` in `afterSign` |
| Partial / inconsistent set | Build fails fast with the exact missing variable names (no half-signed release) |

Required GitHub repository secrets (all handled by `notarytool`; the `.p12` password is only used on the runner):

| Secret | Purpose |
|---|---|
| `CSC_LINK` | Base64-encoded Developer ID Application `.p12` certificate (`base64 -i cert.p12 \| tr -d '\n'`) |
| `CSC_KEY_PASSWORD` | Password used when exporting the `.p12` |
| `CSC_NAME` | Exact identity, e.g. `Developer ID Application: Flocky Labs (<TEAM_ID>)` (optional but recommended) |
| `APPLE_API_KEY` | Base64 of the `.p8` App Store Connect API key file (`base64 -i AuthKey_<KEY_ID>.p8 \| tr -d '\n'`); raw PEM or an existing `.p8` path also works. Decoded to a `0600` temp file for `notarytool` |
| `APPLE_API_KEY_ID` | Key ID from App Store Connect |
| `APPLE_API_ISSUER` | Issuer ID from App Store Connect (`APPLE_API_KEY_ISSUER` also accepted) |

Alternative to the three `APPLE_API_*` secrets: `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`, or a single `APPLE_KEYCHAIN_PROFILE` created with `xcrun notarytool store-credentials`.

### Local signed build

Import your Developer ID certificate into the macOS keychain, then:

```bash
# Identity auto-discovered from the keychain:
CSC_NAME="Developer ID Application: Flocky Labs (<TEAM_ID>)" npm run dist:mac -w @nesty/desktop

# Or from a .p12 plus an App Store Connect API key (base64 .p8, decoded to a temp file):
CSC_LINK="$(base64 -i cert.p12 | tr -d '\n')" \
CSC_KEY_PASSWORD='…' \
APPLE_API_KEY="$(base64 -i AuthKey_<KEY_ID>.p8 | tr -d '\n')" \
APPLE_API_KEY_ID='<KEY_ID>' \
APPLE_API_ISSUER='<ISSUER_ID>' \
  npm run dist:mac -w @nesty/desktop

# Or from a .p12 plus a stored notarytool profile:
CSC_LINK="$(base64 -i cert.p12 | tr -d '\n')" \
CSC_KEY_PASSWORD='…' \
APPLE_KEYCHAIN_PROFILE='flocky-notary' \
  npm run dist:mac -w @nesty/desktop
```

`hardenedRuntime` is enabled with electron-builder's default entitlements (JIT, unsigned executable memory, disabled library validation) so Electron and the native `onnxruntime-node` addon load correctly under notarization.

### Users of an unsigned build

Until a signed release is published, macOS users need to clear Gatekeeper's quarantine flag after copying `Flocky Nest.app` to `/Applications`:

```bash
xattr -dr com.apple.quarantine "/Applications/Flocky Nest.app"
```

Alternatively: right-click the app → **Open**, or on macOS Sequoia+ go to **System Settings → Privacy & Security → Open Anyway**.

## Documentation

- [docs/kien-truc.md](docs/kien-truc.md) — architecture, package responsibilities, task lifecycle, security.
- [docs/giao-thuc-nest.md](docs/giao-thuc-nest.md) — protocol contract implemented by Nest and open questions.
- [docs/lo-truong.md](docs/lo-truong.md) — milestones, remaining work, open questions.
- Original Flock documentation set: [flocky-labs/flock](https://github.com/flocky-labs/flock) — in particular `docs/07-giao-dien-ket-noi-nest.md`.

## Rename note (2026-12-22)

- The repository was renamed `flocky-labs/nesty-app` → **`flocky-labs/flocky-nest`** (GitHub redirects the old URL). The product is called **Flocky Nest** — the daemon running on each **nest** (worker machine; each nest is like a node in the network, advertising capabilities and receiving work over outbound WSS to the hub).
- Unchanged for now (until a dedicated rename window after D10, to avoid mixing into the IAM migration): `@nesty/*` package names, the `nesty run` CLI, desktop UI strings, and "Nesty" terminology in planning docs.

## License

Apache-2.0 — see [LICENSE](LICENSE).
