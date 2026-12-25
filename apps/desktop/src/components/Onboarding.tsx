import { useState, type FormEvent } from 'react';
import type { ProvisionResult } from '@nesty/nest-client';
import type { ConnectRequest, PublicConfig } from '../../shared/types.js';

interface Props {
  config: PublicConfig;
  busy: boolean;
  /** Provision xong → gọi connect với device token fkn_ vừa nhận. */
  onProvisioned: (
    provision: ProvisionResult,
    request: { name: string; hubUrl: string },
  ) => Promise<void> | void;
  /** Người dùng muốn tự nhập token fkn_ → mở ConnectForm nâng cao. */
  onAdvanced: () => void;
}

const inputClass =
  'w-full rounded-md border-[1.5px] border-edge bg-background px-3 py-2 text-[16px] text-foreground placeholder:text-muted-half transition-colors focus:border-accent-strong';
const labelClass = 'mb-1.5 block font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted';
const stepClass = 'mt-1 font-mono text-[13px] font-semibold tracking-[0.12em] text-muted';

type Phase = 'form' | 'provisioning' | 'connecting' | 'done';

/**
 * Onboarding 3 bước (#47, NESTY-AC4): nhập API key `fk_` (scope
 * `nest:provision`) → IPC `nesty:provision` đổi sang device token `fkn_`
 * (tự thăng role nesty phía IAM) → kết nối hub luôn với token đó.
 *
 * Token device chỉ đi qua return value của IPC, không log; nếu máy không có
 * keychain, notice fail-closed của main process sẽ hiện sau khi connect —
 * token chỉ giữ trong bộ nhớ, phải provision lại sau khi khởi động lại.
 */
export function Onboarding({ config, busy, onProvisioned, onAdvanced }: Props) {
  const [apiKey, setApiKey] = useState('');
  const [name, setName] = useState(config.name);
  const [hubUrl, setHubUrl] = useState(config.hubUrl);
  const [phase, setPhase] = useState<Phase>('form');
  const [result, setResult] = useState<ProvisionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const working = phase === 'provisioning' || phase === 'connecting' || busy;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setPhase('provisioning');
    try {
      const provision = await window.nesty?.provision({
        apiKey: apiKey.trim(),
        name: name.trim(),
        hubUrl: hubUrl.trim(),
      });
      if (!provision) throw new Error('Provisioning only runs inside the Nesty desktop app (Electron).');
      setResult(provision);
      setPhase('connecting');
      await onProvisioned(provision, { name: name.trim(), hubUrl: hubUrl.trim() });
      setPhase('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase('form');
    }
  };

  if (phase === 'done') return null;

  return (
    <section aria-labelledby="onboarding-heading">
      <h2 id="onboarding-heading" className="text-2xl font-bold tracking-tight">
        Get started with Nesty
      </h2>
      <p className="mt-2 max-w-[58ch] text-sm leading-relaxed text-muted">
        Three steps: grab an API key from the Flocky web console, let Nesty register this machine
        as a nest, then connect straight to the hub. No open ports or public IP required.
      </p>

      <ol className="mt-7 space-y-8">
        <li className="grid grid-cols-[2.2rem_1fr] gap-x-3">
          <span className={stepClass} aria-hidden="true">01</span>
          <div>
            <h3 className="font-semibold text-foreground">Enter your API key</h3>
            <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-muted">
              Create a key with the <span className="font-mono text-[13px]">nest:provision</span>{' '}
              scope in the Flocky web console (API keys section). The key starts with{' '}
              <span className="font-mono text-[13px]">fk_</span>.
            </p>
            <form onSubmit={(event) => void handleSubmit(event)} className="mt-4 grid gap-x-8 gap-y-6 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="onb-api-key" className={labelClass}>
                  Your API key
                </label>
                <input
                  id="onb-api-key"
                  type="password"
                  autoComplete="off"
                  required
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="fk_…"
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label htmlFor="onb-name" className={labelClass}>
                  Nest name
                </label>
                <input
                  id="onb-name"
                  type="text"
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="onb-hub-url" className={labelClass}>
                  Hub address (WSS)
                </label>
                <input
                  id="onb-hub-url"
                  type="url"
                  required
                  value={hubUrl}
                  onChange={(event) => setHubUrl(event.target.value)}
                  placeholder="wss://nest.flocky.nolanle.dev/nest/ws"
                  className={inputClass}
                />
                <p className="mt-1 text-[12px] text-muted">
                  Defaults to the official hub; only change it when running a local hub.
                </p>
              </div>
              <div className="sm:col-span-2">
                {error ? (
                  <p
                    role="alert"
                    className="mb-4 max-w-[52ch] rounded-md border-[1.5px] border-danger bg-danger-soft px-4 py-3 text-sm text-danger"
                  >
                    {error}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={working}
                  className="rounded-md border-2 border-foreground bg-foreground px-[18px] py-3 font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] text-background shadow-offset transition-colors hover:bg-surface hover:text-foreground disabled:cursor-progress disabled:opacity-60"
                >
                  {phase === 'provisioning'
                    ? 'Registering nest…'
                    : phase === 'connecting'
                      ? 'Connecting to hub…'
                      : 'Register nest and connect'}
                </button>
                <p className="mt-3 text-[13px] text-muted">
                  The API key is used once to obtain a device token and is never stored.
                </p>
              </div>
            </form>
          </div>
        </li>
        <li className="grid grid-cols-[2.2rem_1fr] gap-x-3">
          <span className={`${stepClass} text-muted-half`} aria-hidden="true">02</span>
          <div>
            <h3 className="font-semibold text-muted">Nesty registers this machine</h3>
            <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-muted">
              The hardware manifest plus the enabled capability list are sent to the hub; the hub
              returns a device token{' '}
              <span className="font-mono text-[13px]">fkn_</span>. Without a keychain on the
              machine, the token stays in memory only — after a restart you provision again
              (step 1).
            </p>
          </div>
        </li>
        <li className="grid grid-cols-[2.2rem_1fr] gap-x-3">
          <span className={`${stepClass} text-muted-half`} aria-hidden="true">03</span>
          <div>
            <h3 className="font-semibold text-muted">Run</h3>
            <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-muted">
              Nesty opens a WSS connection to {hubUrl}, receives offers and runs tasks right on
              this machine. The main screen shows the nest bowls, the task feed and credits.
            </p>
          </div>
        </li>
      </ol>

      <p className="mt-6 text-[13px] text-muted">
        Already have a device token{' '}
        <span className="font-mono text-[13px]">fkn_</span>?{' '}
        <button
          type="button"
          onClick={onAdvanced}
          className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-accent-strong underline-offset-2 hover:underline"
        >
          Connect manually
        </button>
        {result ? (
          <>
            {' '}
            · nest registered: <span className="font-mono text-[13px]">{result.nest_id}</span>
          </>
        ) : null}
      </p>
    </section>
  );
}
