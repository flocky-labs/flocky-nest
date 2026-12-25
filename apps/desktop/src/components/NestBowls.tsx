import type { TaskSnapshot } from '@nesty/nest-client';
import { PHASE_LABEL } from '../format.js';

const CURVES = [
  { d: 'M 12 40 Q 100 184 188 40', opacity: 0.55 },
  { d: 'M 30 40 Q 100 168 170 40', opacity: 0.4 },
  { d: 'M 48 40 Q 100 152 152 40', opacity: 0.28 },
  { d: 'M 66 40 Q 100 136 134 40', opacity: 0.18 },
];

function isBusy(task: TaskSnapshot | null): task is TaskSnapshot {
  return task !== null && task.phase !== 'settled' && task.phase !== 'aborted' && task.phase !== 'idle';
}

/** Sơ đồ "sân tổ": mỗi ngăn là một slot thực thi, trứng vàng là task đang chạy. */
export function NestBowls({
  maxSlots,
  tasks,
}: {
  maxSlots: number;
  tasks: TaskSnapshot[];
}) {
  const active = tasks.filter(isBusy);
  const slots = Array.from({ length: Math.max(1, maxSlots) }, (_, index) => active[index] ?? null);
  const freeCount = Math.max(0, maxSlots - active.length);

  return (
    <section aria-labelledby="bowls-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="bowls-heading" className="text-2xl font-bold tracking-tight">
          Nest bowls
        </h2>
        <p className="font-mono text-[12px] tabular-nums text-muted">
          {active.length} slots running, {freeCount} free
        </p>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-7 sm:grid-cols-3">
        {slots.map((task, index) => {
          const busy = isBusy(task);
          const label = busy
            ? `Slot ${index + 1}: ${task.capabilityId}, ${PHASE_LABEL[task.phase]}`
            : `Slot ${index + 1}: empty`;
          return (
            <figure key={index} className="flex flex-col items-center">
              <svg
                viewBox="0 0 200 128"
                className="w-full max-w-[212px]"
                role="img"
                aria-label={label}
              >
                {CURVES.map((curve, curveIndex) => (
                  <path
                    key={curveIndex}
                    d={curve.d}
                    fill="none"
                    className="stroke-foreground"
                    strokeOpacity={curve.opacity}
                    strokeWidth={2.6}
                    strokeLinecap="round"
                  />
                ))}
                {busy ? (
                  <circle cx="100" cy="78" r="10.5" className="egg-busy fill-amber" />
                ) : (
                  <circle
                    cx="100"
                    cy="78"
                    r="8.5"
                    className="fill-none stroke-edge"
                    strokeWidth="1.6"
                    strokeDasharray="3 5"
                  />
                )}
              </svg>
              <figcaption className="-mt-1 flex min-h-[3.2rem] flex-col items-center text-center">
                {busy ? (
                  <>
                    <span className="font-mono text-[13px] font-semibold text-foreground">{task.capabilityId}</span>
                    <span className="text-[13px] text-muted">{PHASE_LABEL[task.phase]}</span>
                  </>
                ) : (
                  <span className="text-[13px] text-muted">Empty slot</span>
                )}
              </figcaption>
            </figure>
          );
        })}
      </div>

      <p className="mt-3 max-w-[62ch] text-sm leading-relaxed text-muted">
        Each bowl is one execution slot. When a task settles or is cancelled, its input file is
        deleted from the machine.
      </p>
    </section>
  );
}
