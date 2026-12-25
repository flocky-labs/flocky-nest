import { useEffect, useRef } from 'react';
import type { ConnectionState, LogEntry } from '@nesty/nest-client';
import { clockTime } from '../format.js';

/**
 * Terminal well (kit #60, spec §4): face black in both themes, Plex Mono
 * 12px / 1.75, hairline face borders. Log levels stay state-coloured:
 * debug face-muted, info face-fg, warn amber, error danger.
 */
const LEVEL_CLASS: Record<LogEntry['level'], string> = {
  debug: 'text-face-muted',
  info: 'text-face-fg',
  warn: 'text-amber',
  error: 'text-danger',
};

export function ActivityFeed({
  logs,
  state,
}: {
  logs: LogEntry[];
  state: ConnectionState;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  const online = state === 'online';

  return (
    <section aria-labelledby="log-heading">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="log-heading" className="text-2xl font-bold tracking-tight">
          Session log
        </h2>
        <span className="inline-flex items-center gap-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted">
          <span
            className={`h-2 w-2 rounded-full ${online ? 'bg-led-deep' : 'bg-face-muted'}`}
            aria-hidden="true"
          />
          {online ? 'live' : 'paused'}
        </span>
      </div>

      <div
        ref={scroller}
        className="log-scroll mt-4 max-h-[430px] overflow-y-auto rounded-md border border-face-edge bg-face px-5 py-5 font-mono text-[12px] leading-[1.75] text-face-fg shadow-offset sm:px-6"
      >
        {logs.length === 0 ? (
          <p className="leading-relaxed text-face-muted">
            No log lines yet. Once Nesty reaches the hub, each step — hello, bid, input download,
            result upload — shows up here.
          </p>
        ) : (
          <ol aria-live="polite" className="space-y-1">
            {logs.slice(-120).map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="grid grid-cols-[auto_1fr] gap-x-3">
                <time className="text-face-muted tabular-nums">{clockTime(entry.at)}</time>
                <span className={LEVEL_CLASS[entry.level]}>{entry.message ?? entry.event}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
