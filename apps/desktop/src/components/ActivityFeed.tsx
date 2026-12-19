import { useEffect, useRef } from 'react';
import type { ConnectionState, LogEntry } from '@nesty/nest-client';
import { clockTime } from '../format.js';

const LEVEL_CLASS: Record<LogEntry['level'], string> = {
  debug: 'text-mist/60',
  info: 'text-paper/90',
  warn: 'text-[#f0b45a]',
  error: 'text-[#ff9d7a]',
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
        <h2 id="log-heading" className="font-display text-2xl">
          Nhật ký phiên
        </h2>
        <span className="inline-flex items-center gap-2 text-sm text-ink-soft">
          <span
            className={`h-2 w-2 rounded-full ${online ? 'bg-moss' : 'bg-ink/25'}`}
            aria-hidden="true"
          />
          {online ? 'đang nhận' : 'tạm dừng'}
        </span>
      </div>

      <div
        ref={scroller}
        className="log-scroll mt-4 max-h-[430px] overflow-y-auto rounded-[26px] bg-ink px-5 py-5 text-paper shadow-[5px_6px_0_0_rgba(18,35,31,0.14)] sm:px-6"
      >
        {logs.length === 0 ? (
          <p className="text-sm leading-relaxed text-paper/60">
            Chưa có dòng nhật ký nào. Khi Nesty nối được hub, từng bước hello, bid, nhận tệp và nộp
            kết quả sẽ hiện ở đây.
          </p>
        ) : (
          <ol aria-live="polite" className="space-y-2.5 text-[13px] leading-relaxed">
            {logs.slice(-120).map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="grid grid-cols-[auto_1fr] gap-x-3">
                <time className="text-mist/70 tabular-nums">{clockTime(entry.at)}</time>
                <span className={LEVEL_CLASS[entry.level]}>{entry.message ?? entry.event}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
