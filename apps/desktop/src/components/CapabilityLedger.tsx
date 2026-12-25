import type { CapabilityDeclaration } from '@nesty/protocol';
import type { ProviderInfo } from '../../shared/types.js';

interface Props {
  providers: ProviderInfo[];
  enabledIds: string[];
  live: CapabilityDeclaration[];
  pendingId: string | null;
  onToggle: (id: string, enabled: boolean) => void;
}

export function CapabilityLedger({ providers, enabledIds, live, pendingId, onToggle }: Props) {
  return (
    <section aria-labelledby="cap-heading" className="mt-12">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="cap-heading" className="text-2xl font-bold tracking-tight">
          Capabilities to expose
        </h2>
        <p className="text-sm text-muted">The hub only sends offers for enabled capabilities.</p>
      </div>

      <ul className="mt-4 border-t border-edge">
        {providers.map((provider) => {
          const liveCap = live.find((cap) => cap.capability_id === provider.id);
          const on = provider.implemented && enabledIds.includes(provider.id);
          const pending = pendingId === provider.id;
          return (
            <li
              key={provider.id}
              className="grid grid-cols-[1fr_auto] items-start gap-4 border-b border-edge py-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span
                    className={`text-[17px] font-semibold ${
                      provider.implemented ? 'text-foreground' : 'text-muted'
                    }`}
                  >
                    {provider.label}
                  </span>
                  <span className="font-mono text-[13px] text-muted">{provider.id}</span>
                </div>
                <p className="mt-1 max-w-[54ch] text-sm leading-relaxed text-muted">
                  {provider.description}
                </p>
                {provider.implemented && on && liveCap ? (
                  <p className="mt-1.5 font-mono text-[12px] tabular-nums text-muted">
                    contract {liveCap.contract_version} — accepts files up to{' '}
                    {liveCap.accepts.input_max_mb} MB
                  </p>
                ) : null}
              </div>

              {provider.implemented ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={`${on ? 'Disable' : 'Enable'} ${provider.label}`}
                  disabled={pending}
                  onClick={() => onToggle(provider.id, !on)}
                  className="inline-flex items-center gap-2.5 rounded-sm py-1 disabled:cursor-progress disabled:opacity-60"
                >
                  <span
                    className={`relative h-7 w-12 rounded-sm border-[1.5px] transition-colors duration-200 ${
                      on ? 'border-foreground bg-foreground' : 'border-edge bg-transparent'
                    }`}
                  >
                    <span
                      className={`absolute top-[3px] left-[3px] h-[18px] w-[18px] rounded-sm transition-transform duration-200 ${
                        on ? 'translate-x-[18px] bg-background' : 'translate-x-0 bg-edge'
                      }`}
                    />
                  </span>
                  <span className="w-[4.6rem] text-left font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted">
                    {pending ? 'saving…' : on ? 'On' : 'Off'}
                  </span>
                </button>
              ) : (
                <span className="mono-micro mt-0.5 rounded-sm border-[1.5px] border-edge bg-well px-2 py-1 whitespace-nowrap text-muted">
                  not implemented
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
