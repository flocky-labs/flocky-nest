import type { ConnectionState } from '@nesty/nest-client';

/**
 * State chip, Flight Deck LED semantics (kit #60, spec §4): online = LED
 * green (`led-deep` on bone), in-flight = amber + pulse, offline = grey,
 * no decoration. The old rotated rubber-stamp panel becomes a machined
 * state plate: 1.5px border, offset shadow, mono label.
 */
const META: Record<
  ConnectionState,
  { label: string; hint: string; ring: string; text: string; dot: string }
> = {
  idle: {
    label: 'Idle',
    hint: 'no connection yet',
    ring: 'border-edge',
    text: 'text-muted',
    dot: 'bg-face-muted',
  },
  connecting: {
    label: 'Connecting',
    hint: 'opening connection to the hub',
    ring: 'border-amber',
    text: 'text-amber-strong',
    dot: 'bg-amber',
  },
  handshaking: {
    label: 'Handshaking',
    hint: 'hello sent, waiting for welcome',
    ring: 'border-amber',
    text: 'text-amber-strong',
    dot: 'bg-amber',
  },
  online: {
    label: 'On duty',
    hint: 'ready to receive offers',
    ring: 'border-led-deep',
    text: 'text-success',
    dot: 'bg-led-deep',
  },
  reconnecting: {
    label: 'Reconnecting',
    hint: 'retrying with backoff',
    ring: 'border-amber',
    text: 'text-amber-strong',
    dot: 'bg-amber',
  },
  stopped: {
    label: 'Stopped',
    hint: 'bye sent to the hub',
    ring: 'border-edge',
    text: 'text-muted',
    dot: 'bg-face-muted',
  },
};

export function StatusStamp({
  state,
  sessionId,
}: {
  state: ConnectionState;
  sessionId: string | null;
}) {
  const meta = META[state];
  const inFlight = state === 'connecting' || state === 'handshaking' || state === 'reconnecting';
  return (
    <div className={`shrink-0 rounded-md border-[1.5px] ${meta.ring} bg-surface px-5 py-3.5 shadow-offset`}>
      <div className="flex items-center gap-3">
        <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
          {inFlight ? (
            <span
              className={`absolute inline-flex h-full w-full animate-ping rounded-full ${meta.dot} opacity-60`}
            />
          ) : null}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${meta.dot}`} />
        </span>
        <span
          className={`font-mono text-[15px] leading-none font-semibold uppercase tracking-[0.12em] ${meta.text}`}
        >
          {meta.label}
        </span>
      </div>
      <p className="mt-1.5 pl-[22px] font-mono text-[11px] tabular-nums text-muted">
        {sessionId ? `session ${sessionId}` : meta.hint}
      </p>
    </div>
  );
}
