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
        <h2 id="cap-heading" className="font-display text-2xl">
          Capabilities to expose
        </h2>
        <p className="text-sm text-ink-soft">The hub only sends offers for enabled capabilities.</p>
      </div>

      <ul className="mt-4 border-t border-ink/15">
        {providers.map((provider) => {
          const liveCap = live.find((cap) => cap.capability_id === provider.id);
          const on = provider.implemented && enabledIds.includes(provider.id);
          const pending = pendingId === provider.id;
          return (
            <li
              key={provider.id}
              className="grid grid-cols-[1fr_auto] items-start gap-4 border-b border-ink/15 py-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span
                    className={`text-[17px] font-semibold ${
                      provider.implemented ? 'text-ink' : 'text-ink-soft'
                    }`}
                  >
                    {provider.label}
                  </span>
                  <span className="text-sm text-ink-soft">{provider.id}</span>
                </div>
                <p className="mt-1 max-w-[54ch] text-sm leading-relaxed text-ink-soft">
                  {provider.description}
                </p>
                {provider.implemented && on && liveCap ? (
                  <p className="mt-1.5 text-[13px] text-moss-deep">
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
                  className="inline-flex items-center gap-2.5 rounded-full py-1 disabled:cursor-progress disabled:opacity-60"
                >
                  <span
                    className={`relative h-7 w-12 rounded-full transition-colors duration-200 ${
                      on ? 'bg-moss' : 'bg-ink/15'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-paper shadow-sm transition-transform duration-200 ${
                        on ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </span>
                  <span className="w-[4.6rem] text-left text-sm font-medium text-ink-soft">
                    {pending ? 'saving…' : on ? 'On' : 'Off'}
                  </span>
                </button>
              ) : (
                <span className="mt-0.5 rounded-full border border-ink/20 px-3 py-1 text-xs whitespace-nowrap text-ink-soft">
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
