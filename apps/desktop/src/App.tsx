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
    <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true" className="text-ink">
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

function ConnectionFacts({ snapshot, now }: { snapshot: ClientSnapshot | null; now: number }) {
  if (!snapshot) {
    return (
      <div className="mt-8 flex flex-wrap gap-x-8 gap-y-1.5 border-y border-ink/15 py-3 text-sm text-ink-soft">
        <span>
          <span className="font-medium text-ink">Hub</span> not connected
        </span>
        <span>
          <span className="font-medium text-ink">Mode</span> awaiting setup
        </span>
      </div>
    );
  }
  return (
    <div className="mt-8 flex flex-wrap gap-x-8 gap-y-1.5 border-y border-ink/15 py-3 text-sm text-ink-soft">
      <span className="min-w-0 break-all">
        <span className="font-medium text-ink">Hub</span> {snapshot.hubUrl}
      </span>
      <span>
        <span className="font-medium text-ink">Last pong</span> {timeAgo(snapshot.lastPongAt, now)}
      </span>
      <span>
        <span className="font-medium text-ink">Slots</span> {snapshot.activeSlots}/
        {snapshot.maxConcurrentTasks} running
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
      <h2 id="how-heading" className="font-display text-2xl">
        How a job flows through the nest
      </h2>
      <ol className="mt-5 space-y-5">
        {STEPS.map((step, index) => (
          <li key={step.title} className="grid grid-cols-[2.2rem_1fr] gap-x-3">
            <span
              className="font-display text-[2rem] leading-[0.9] font-medium text-moss"
              aria-hidden="true"
            >
              {index + 1}
            </span>
            <div>
              <h3 className="font-semibold text-ink">{step.title}</h3>
              <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-ink-soft">{step.body}</p>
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
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      off();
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
      <main className="paper-field flex min-h-screen items-center justify-center px-6">
        <p role="alert" className="max-w-[46ch] rounded-2xl border border-clay/40 bg-clay/10 px-5 py-4 text-clay">
          Could not read Nesty state: {fatal}
        </p>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="paper-field flex min-h-screen items-center justify-center px-6">
        <p className="text-ink-soft">Opening Nesty…</p>
      </main>
    );
  }

  const { snapshot, config, logs, availableProviders } = state;
  const connection: ConnectionState = snapshot?.state ?? 'idle';
  const running = Boolean(snapshot && RUNNING_STATES.includes(snapshot.state));
  const displayName = snapshot?.name ?? config.name;

  return (
    <main className="paper-field flex min-h-screen flex-col">
      <div className="mx-auto flex w-full max-w-[1180px] flex-1 flex-col px-6 py-8 sm:px-10 lg:px-14 lg:py-12">
        <header className="flex flex-wrap items-start justify-between gap-8">
          <div className="min-w-0 max-w-[44rem]">
            <div className="flex items-center gap-3">
              <NestMark />
              <span className="font-display text-[1.4rem] leading-none font-medium tracking-tight">
                Nesty
              </span>
              <span className="text-xs text-ink-soft">v{appVersion}</span>
            </div>
            <h1 className="mt-5 font-display text-[clamp(2.7rem,6vw,4.8rem)] leading-[0.92] font-medium tracking-[-0.025em] break-words">
              {displayName}
            </h1>
            <p className="mt-4 max-w-[48ch] text-[15px] leading-relaxed text-ink-soft">
              The nest on this machine takes work from flocky-hub, runs it in a folder of its own
              and returns the result to the hub.
            </p>
          </div>
          <StatusStamp state={connection} sessionId={snapshot?.sessionId ?? null} />
        </header>

        <ConnectionFacts snapshot={running ? snapshot : null} now={now} />

        {/* Tab rail (UI spec §6): active tab = ink text + 2px amber underline —
            amber chỉ dùng cho điểm active, không chỗ nào khác trong tab. */}
        <nav role="tablist" aria-label="Nesty sections" className="mt-6 flex gap-x-7 border-b border-ink/15">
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
                className={`-mb-px border-b-2 pb-2.5 text-sm font-semibold transition-colors ${
                  active ? 'border-amber text-ink' : 'border-transparent text-ink-soft hover:text-ink'
                }`}
              >
                {entry.label}
              </button>
            );
          })}
        </nav>

        {state.notice ? (
          <p className="mt-5 rounded-2xl border border-amber/50 bg-amber/10 px-4 py-3 text-sm text-ink">
            {state.notice}
          </p>
        ) : null}
        {actionError ? (
          <p
            role="alert"
            className="mt-5 rounded-2xl border border-clay/40 bg-clay/10 px-4 py-3 text-sm text-clay"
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
                  // Bước 3: connect luôn bằng device token fkn_ vừa nhận —
                  // token không đụng vào input, không log.
                  await handleConnect({
                    hubUrl: request.hubUrl,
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
                  className="rounded-full border-2 border-ink/25 px-6 py-2.5 text-sm font-semibold text-ink transition-colors hover:border-clay hover:text-clay disabled:cursor-progress disabled:opacity-60"
                >
                  {busyDisconnect ? 'Disconnecting…' : 'Disconnect'}
                </button>
                <span className="text-[13px] text-ink-soft">
                  Nesty sends bye so the hub withdraws any offer still open.
                </span>
              </div>
            ) : (
              <HowItWorks />
            )}
          </div>
        </div>
        )}

        <footer className="mt-14 flex flex-wrap items-center justify-between gap-x-8 gap-y-2 border-t border-ink/15 pt-5 text-[13px] text-ink-soft">
          <p>Nesty {appVersion} — implements the Nest Protocol from the flocky-labs/flock docs (doc 04, 07, 09).</p>
          <p>Input files stay on this machine only while a task is running.</p>
        </footer>
      </div>
    </main>
  );
}
