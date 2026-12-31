import { useEffect, useMemo, useState } from 'react';
import type { ClientSnapshot, ConnectionState } from '@nesty/nest-client';
import { getBridge, isDesktop } from './bridge.js';
import { ActivityFeed } from './components/ActivityFeed.js';
import { CapabilityLedger } from './components/CapabilityLedger.js';
import { ConnectForm } from './components/ConnectForm.js';
import { CreditsCard } from './components/CreditsCard.js';
import { EarningsTab } from './components/EarningsTab.js';
import { NestBowls } from './components/NestBowls.js';
import { Onboarding } from './components/Onboarding.js';
import { RecentTasks } from './components/RecentTasks.js';
import { StatusStamp } from './components/StatusStamp.js';
import { timeAgo } from './format.js';
import type { ConnectRequest, DesktopState } from '../shared/types.js';

const RUNNING_STATES: ConnectionState[] = ['connecting', 'handshaking', 'online', 'reconnecting'];

type TabId = 'overview' | 'earnings';

function toMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

function NestMark() {
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true" className="text-foreground">
      <path
        d="M3.5 16 Q18 31 32.5 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M8.5 11.5 Q18 22.5 27.5 11.5"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.6"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="18" cy="10" r="4.6" className="fill-amber" />
    </svg>
  );
}

/**
 * Flight Deck titlebar (kit #60, spec §4): the instrument face — black in
 * BOTH themes, mono overline left, serial stamp right. Sits above the OS
 * window chrome as the first strip of the renderer.
 */
function Titlebar({ name, version, sessionId }: { name: string; version: string; sessionId: string | null }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-face-edge bg-face px-5 py-2.5 text-face-fg sm:px-8">
      <span className="mono-overline truncate">
        FLOCKY NEST — <span className="text-face-fg">{name}</span>
      </span>
      <span className="mono-micro shrink-0 text-face-muted tabular-nums">
        V{version} · SN {sessionId ?? '—'}
      </span>
    </div>
  );
}

function ConnectionFacts({ snapshot, now }: { snapshot: ClientSnapshot | null; now: number }) {
  if (!snapshot) {
    return (
      <div className="mt-8 flex flex-wrap gap-x-8 gap-y-1.5 border-y border-edge py-3 text-sm text-muted">
        <span>
          <span className="mono-overline mr-2 text-muted">Hub</span> not connected
        </span>
        <span>
          <span className="mono-overline mr-2 text-muted">Mode</span> awaiting setup
        </span>
      </div>
    );
  }
  return (
    <div className="mt-8 flex flex-wrap gap-x-8 gap-y-1.5 border-y border-edge py-3 text-sm text-muted">
      <span className="min-w-0 break-all">
        <span className="mono-overline mr-2 text-muted">Hub</span>{' '}
        <span className="font-mono tabular-nums text-foreground">{snapshot.hubUrl}</span>
      </span>
      <span>
        <span className="mono-overline mr-2 text-muted">Last pong</span>{' '}
        <span className="font-mono tabular-nums text-foreground">{timeAgo(snapshot.lastPongAt, now)}</span>
      </span>
      <span>
        <span className="mono-overline mr-2 text-muted">Slots</span>{' '}
        <span className="font-mono tabular-nums text-foreground">
          {snapshot.activeSlots}/{snapshot.maxConcurrentTasks}
        </span>{' '}
        running
      </span>
    </div>
  );
}

const STEPS = [
  {
    title: 'Hub sends an offer',
    body: 'Nesty looks at the enabled capabilities and the free slots, then sends a bid within bid_deadline_ms (3 seconds by default). A bid is only an estimate — it costs no compute.',
  },
  {
    title: 'Bid won, input downloaded',
    body: 'task_assign comes with a presigned download URL. The file is verified against sha256 before it is written into the task folder.',
  },
  {
    title: 'Run locally, submit the result',
    body: 'The tool runs on this machine. The result is PUT to the URL the hub issued, then Nesty sends result_ready with sha256 and self_check.',
  },
  {
    title: 'Wait for settlement, then clean up',
    body: 'task_settled reports whether the result was accepted. Either way, the input file is deleted from the machine right after.',
  },
];

function HowItWorks() {
  return (
    <section aria-labelledby="how-heading" className="mt-10">
      <h2 id="how-heading" className="text-2xl font-bold tracking-tight">
        How a job flows through the nest
      </h2>
      <ol className="mt-5 space-y-5">
        {STEPS.map((step, index) => (
          <li key={step.title} className="grid grid-cols-[2.2rem_1fr] gap-x-3">
            <span className="mt-1 font-mono text-[13px] font-semibold tracking-[0.12em] text-muted" aria-hidden="true">
              {String(index + 1).padStart(2, '0')}
            </span>
            <div>
              <h3 className="font-semibold text-foreground">{step.title}</h3>
              <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-muted">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function App() {
  const bridge = useMemo(() => getBridge(), []);
  const [state, setState] = useState<DesktopState | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyConnect, setBusyConnect] = useState(false);
  const [busyDisconnect, setBusyDisconnect] = useState(false);
  const [pendingProvider, setPendingProvider] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Người dùng chọn nhập token fkn_ thủ công thay vì onboarding API key. */
  const [advanced, setAdvanced] = useState(false);
  const [tab, setTab] = useState<TabId>('overview');
  // Version từ app.getVersion() — hết hardcode v0.1.0 ở badge/footer (v0.2.0).
  const [appVersion, setAppVersion] = useState('0.2.0');

  useEffect(() => {
    let alive = true;
    const off = bridge.onState((next) => {
      if (alive) setState(next);
    });
    bridge
      .getState()
      .then((initial) => {
        if (alive) setState(initial);
      })
      .catch((error: unknown) => {
        if (alive) setFatal(toMessage(error));
      });
    bridge
      .getAppVersion()
      .then((version) => {
        if (alive) setAppVersion(version);
      })
      .catch(() => {});
    // Flight Deck theming (spec §5): html[data-theme] is the single switch.
    // index.html already applied the matchMedia fallback before first paint;
    // the bridge value (nativeTheme push in Electron) corrects it if needed.
    bridge
      .getTheme()
      .then((theme) => {
        document.documentElement.dataset.theme = theme;
      })
      .catch(() => {});
    const offTheme = bridge.onThemeChanged((theme) => {
      document.documentElement.dataset.theme = theme;
    });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      off();
      offTheme();
      clearInterval(timer);
    };
  }, [bridge]);

  const handleConnect = async (request: ConnectRequest) => {
    setBusyConnect(true);
    setActionError(null);
    try {
      await bridge.connect(request);
      setNow(Date.now());
    } catch (error) {
      setActionError(toMessage(error));
    } finally {
      setBusyConnect(false);
    }
  };

  const handleDisconnect = async () => {
    setBusyDisconnect(true);
    setActionError(null);
    try {
      await bridge.disconnect();
      setNow(Date.now());
    } catch (error) {
      setActionError(toMessage(error));
    } finally {
      setBusyDisconnect(false);
    }
  };

  const handleToggle = async (id: string, enabled: boolean) => {
    setPendingProvider(id);
    setActionError(null);
    try {
      await bridge.setProvider(id, enabled);
    } catch (error) {
      setActionError(toMessage(error));
    } finally {
      setPendingProvider(null);
    }
  };

  if (fatal) {
    return (
      <main className="flex min-h-screen flex-col bg-background">
        <Titlebar name="—" version="—" sessionId={null} />
        <div className="dot-grid flex flex-1 items-center justify-center px-6">
          <p
            role="alert"
            className="max-w-[46ch] rounded-md border-[1.5px] border-danger bg-danger-soft px-5 py-4 text-sm text-danger"
          >
            Could not read Nesty state: {fatal}
          </p>
        </div>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="flex min-h-screen flex-col bg-background">
        <Titlebar name="—" version="—" sessionId={null} />
        <div className="dot-grid flex flex-1 items-center justify-center px-6">
          <p className="text-muted">Opening Nesty…</p>
        </div>
      </main>
    );
  }

  const { snapshot, config, logs, availableProviders } = state;
  const connection: ConnectionState = snapshot?.state ?? 'idle';
  const running = Boolean(snapshot && RUNNING_STATES.includes(snapshot.state));
  const displayName = snapshot?.name ?? config.name;

  return (
    <main className="flex min-h-screen flex-col bg-background">
      <Titlebar name={displayName} version={appVersion} sessionId={snapshot?.sessionId ?? null} />
      <div className="mx-auto flex w-full max-w-[1180px] flex-1 flex-col px-6 py-8 sm:px-10 lg:px-14 lg:py-12">
        <header className="flex flex-wrap items-start justify-between gap-8">
          <div className="min-w-0 max-w-[44rem]">
            <div className="flex items-center gap-3">
              <NestMark />
              <span className="text-[1.4rem] leading-none font-semibold tracking-tight">Nesty</span>
              <span className="font-mono text-xs tabular-nums text-muted">v{appVersion}</span>
            </div>
            <h1 className="mt-5 text-[clamp(2.7rem,6vw,4.8rem)] leading-[0.95] font-bold tracking-[-0.033em] break-words">
              {displayName}
            </h1>
            <p className="mt-4 max-w-[48ch] text-[15px] leading-relaxed text-muted">
              The nest on this machine takes work from flocky-hub, runs it in a folder of its own
              and returns the result to the hub.
            </p>
          </div>
          <StatusStamp state={connection} sessionId={snapshot?.sessionId ?? null} />
        </header>

        <ConnectionFacts snapshot={running ? snapshot : null} now={now} />

        {/* Tab rail: active tab = ink underline + foreground text (kit: amber
            carries state only, so the old amber underline becomes ink). */}
        <nav role="tablist" aria-label="Nesty sections" className="mt-6 flex gap-x-7 border-b border-edge">
          {(
            [
              { id: 'overview', label: 'Overview' },
              { id: 'earnings', label: 'Earnings' },
            ] as const
          ).map((entry) => {
            const active = tab === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(entry.id)}
                className={`-mb-px border-b-2 pb-2.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] transition-colors ${
                  active
                    ? 'border-foreground text-foreground'
                    : 'border-transparent text-muted hover:text-accent-strong'
                }`}
              >
                {entry.label}
              </button>
            );
          })}
        </nav>

        {state.notice ? (
          <p className="mt-5 rounded-md border-[1.5px] border-amber bg-transparent px-4 py-3 text-sm text-amber-strong">
            {state.notice}
          </p>
        ) : null}
        {actionError ? (
          <p
            role="alert"
            className="mt-5 rounded-md border-[1.5px] border-danger bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {actionError}
          </p>
        ) : null}

        {tab === 'earnings' ? (
          <EarningsTab connected={running} />
        ) : (
        <div className="mt-10 grid flex-1 gap-x-12 gap-y-12 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            {running && snapshot ? (
              <>
                <NestBowls maxSlots={snapshot.maxConcurrentTasks} tasks={snapshot.activeTasks} />
                <CapabilityLedger
                  providers={availableProviders}
                  enabledIds={config.enabledProviders}
                  live={snapshot.capabilities}
                  pendingId={pendingProvider}
                  onToggle={(id, enabled) => void handleToggle(id, enabled)}
                />
                <CreditsCard credits={state.credits} now={now} />
                <RecentTasks tasks={snapshot.recentTasks} now={now} />
              </>
            ) : !config.hasToken && isDesktop() && !advanced ? (
              <Onboarding
                config={config}
                busy={busyConnect}
                onProvisioned={async (provision, request) => {
                  // Step 3: connect straight away with the device token fkn_ —
                  // it never touches an input and is never logged. Hub URL is
                  // resolved by the main process from build-time config.
                  await handleConnect({
                    name: request.name,
                    slots: config.slots,
                    enabledProviders: config.enabledProviders,
                    token: provision.device_token,
                  });
                }}
                onAdvanced={() => setAdvanced(true)}
              />
            ) : (
              <ConnectForm
                config={config}
                providers={availableProviders}
                busy={busyConnect}
                onSubmit={(request) => void handleConnect(request)}
              />
            )}
          </div>

          <div className="min-w-0 lg:col-span-5">
            <ActivityFeed logs={logs} state={connection} />
            {running ? (
              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  disabled={busyDisconnect}
                  className="rounded-md border-2 border-edge bg-transparent px-[13px] py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-foreground transition-colors hover:border-danger hover:text-danger disabled:cursor-progress disabled:opacity-60"
                >
                  {busyDisconnect ? 'Disconnecting…' : 'Disconnect'}
                </button>
                <span className="text-[13px] text-muted">
                  Nesty sends bye so the hub withdraws any offer still open.
                </span>
              </div>
            ) : (
              <HowItWorks />
            )}
          </div>
        </div>
        )}

        <footer className="mt-14 flex flex-wrap items-center justify-between gap-x-8 gap-y-2 border-t border-edge pt-5 text-[13px] text-muted">
          <p>Nesty {appVersion} — implements the Nest Protocol from the flocky-labs/flock docs (doc 04, 07, 09).</p>
          <p>Input files stay on this machine only while a task is running.</p>
        </footer>
      </div>
    </main>
  );
}
