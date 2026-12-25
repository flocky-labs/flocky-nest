import { useState, type FormEvent } from 'react';
import type { ConnectRequest, ProviderInfo, PublicConfig } from '../../shared/types.js';

interface Props {
  config: PublicConfig;
  providers: ProviderInfo[];
  busy: boolean;
  onSubmit: (request: ConnectRequest) => void;
}

const inputClass =
  'w-full rounded-md border-[1.5px] border-edge bg-background px-3 py-2 text-[16px] text-foreground placeholder:text-muted-half transition-colors focus:border-accent-strong';
const labelClass = 'mb-1.5 block font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted';

export function ConnectForm({ config, providers, busy, onSubmit }: Props) {
  const [hubUrl, setHubUrl] = useState(config.hubUrl);
  const [name, setName] = useState(config.name);
  const [token, setToken] = useState('');
  const [slots, setSlots] = useState(String(config.slots));
  const [enabled, setEnabled] = useState<string[]>(
    config.enabledProviders.length > 0 ? config.enabledProviders : ['mock.echo'],
  );

  const implemented = providers.filter((provider) => provider.implemented);

  const toggle = (id: string) => {
    setEnabled((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedSlots = Math.min(8, Math.max(1, Number.parseInt(slots, 10) || 1));
    onSubmit({
      hubUrl: hubUrl.trim(),
      name: name.trim(),
      slots: parsedSlots,
      enabledProviders: enabled,
      token: token.trim() || undefined,
    });
  };

  return (
    <section aria-labelledby="connect-heading">
      <h2 id="connect-heading" className="text-2xl font-bold tracking-tight">
        Connect to flocky-hub
      </h2>
      <p className="mt-2 max-w-[58ch] text-sm leading-relaxed text-muted">
        Nesty opens an outbound WSS connection from this machine to the hub — no open ports or
        public IP required. The token and configuration stay on the machine.
      </p>

      <form onSubmit={handleSubmit} className="mt-7 grid gap-x-8 gap-y-6 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="hubUrl" className={labelClass}>
            Hub WSS address
          </label>
          <input
            id="hubUrl"
            name="hubUrl"
            type="url"
            inputMode="url"
            required
            spellCheck={false}
            placeholder="wss://hub.flock.example/nest/ws"
            value={hubUrl}
            onChange={(event) => setHubUrl(event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="nestName" className={labelClass}>
            Nest name
          </label>
          <input
            id="nestName"
            name="nestName"
            type="text"
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="slots" className={labelClass}>
            Parallel execution slots
          </label>
          <input
            id="slots"
            name="slots"
            type="number"
            min={1}
            max={8}
            required
            value={slots}
            onChange={(event) => setSlots(event.target.value)}
            className={`${inputClass} max-w-28 tabular-nums`}
          />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="token" className={labelClass}>
            Nest token
          </label>
          <input
            id="token"
            name="token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required={!config.hasToken}
            placeholder={config.hasToken ? 'Stored securely — leave empty to reuse the saved token' : 'fkn_…'}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            className={inputClass}
          />
          <p className="mt-2 text-[13px] text-muted">
            {config.hasToken
              ? 'The token is encrypted with the OS keychain when available.'
              : 'A fkn_… token issued by the hub for this nest.'}
          </p>
        </div>

        <fieldset className="sm:col-span-2">
          <legend className={labelClass}>Capabilities to expose</legend>
          <div className="flex flex-wrap gap-2.5">
            {implemented.map((provider) => {
              const checked = enabled.includes(provider.id);
              return (
                <label
                  key={provider.id}
                  className={`inline-flex cursor-pointer items-center gap-2.5 rounded-sm border-[1.5px] px-[11px] py-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] transition-colors ${
                    checked
                      ? 'border-foreground bg-surface text-foreground'
                      : 'border-edge bg-transparent text-muted hover:border-accent-strong hover:text-accent-strong'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(provider.id)}
                    className="h-4 w-4 accent-accent"
                  />
                  <span>{provider.label}</span>
                  <span className="text-muted">{provider.id}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 sm:col-span-2">
          <button
            type="submit"
            disabled={busy || enabled.length === 0}
            className="rounded-md border-2 border-foreground bg-foreground px-[18px] py-3 font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] text-background shadow-offset transition-colors hover:bg-surface hover:text-foreground disabled:cursor-progress disabled:opacity-60"
          >
            {busy ? 'Connecting…' : 'Connect to hub'}
          </button>
          {enabled.length === 0 ? (
            <span className="text-sm text-danger">Pick at least one capability to expose.</span>
          ) : null}
        </div>
      </form>
    </section>
  );
}
