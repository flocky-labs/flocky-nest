import type { ConnectionState } from '@nesty/nest-client';

const META: Record<
  ConnectionState,
  { label: string; hint: string; ring: string; text: string; dot: string }
> = {
  idle: {
    label: 'Idle',
    hint: 'no connection yet',
    ring: 'border-ink/25',
    text: 'text-ink-soft',
    dot: 'bg-ink/30',
  },
  connecting: {
    label: 'Connecting',
    hint: 'opening connection to the hub',
    ring: 'border-amber',
    text: 'text-ink',
    dot: 'bg-amber',
  },
  handshaking: {
    label: 'Handshaking',
    hint: 'hello sent, waiting for welcome',
    ring: 'border-amber',
    text: 'text-ink',
    dot: 'bg-amber',
  },
  online: {
    label: 'On duty',
    hint: 'ready to receive offers',
    ring: 'border-moss',
    text: 'text-moss-deep',
    dot: 'bg-moss',
  },
  reconnecting: {
    label: 'Reconnecting',
    hint: 'retrying with backoff',
    ring: 'border-amber',
    text: 'text-ink',
    dot: 'bg-amber',
  },
  stopped: {
    label: 'Stopped',
    hint: 'bye sent to the hub',
    ring: 'border-ink/25',
    text: 'text-ink-soft',
    dot: 'bg-ink/30',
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
    <div
      className={`shrink-0 rotate-[-2.5deg] rounded-[22px] border-2 ${meta.ring} bg-paper/60 px-5 py-3.5 shadow-[3px_3px_0_0_rgba(18,35,31,0.12)]`}
    >
      <div className="flex items-center gap-3">
        <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
          {inFlight ? (
            <span
              className={`absolute inline-flex h-full w-full animate-ping rounded-full ${meta.dot} opacity-60`}
            />
          ) : null}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${meta.dot}`} />
        </span>
        <span className={`font-display text-[1.7rem] leading-none font-medium ${meta.text}`}>
          {meta.label}
        </span>
      </div>
      <p className="mt-1.5 pl-[22px] text-xs text-ink-soft">
        {sessionId ? `session ${sessionId}` : meta.hint}
      </p>
    </div>
  );
}
