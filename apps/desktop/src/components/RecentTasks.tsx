import type { TaskSnapshot } from '@nesty/nest-client';
import { OUTCOME_LABEL, PHASE_LABEL, shortId, timeAgo } from '../format.js';

const DOT: Record<string, string> = {
  accepted: 'bg-led-deep',
  rejected: 'bg-face-muted',
  cancelled: 'bg-danger',
  failed: 'bg-danger',
};

function describe(task: TaskSnapshot): { label: string; tone: string } {
  if (task.phase === 'settled') {
    const outcome = task.outcome ?? 'failed';
    return {
      label: OUTCOME_LABEL[outcome] ?? outcome,
      tone: DOT[outcome] ?? 'bg-face-muted',
    };
  }
  if (task.phase === 'aborted') {
    return { label: PHASE_LABEL.aborted, tone: 'bg-danger' };
  }
  // Phase đang chạy — hiển thị đúng từng bước của state machine (doc 07 §6).
  return { label: PHASE_LABEL[task.phase] ?? 'running', tone: 'bg-amber' };
}

export function RecentTasks({ tasks, now }: { tasks: TaskSnapshot[]; now: number }) {
  return (
    <section aria-labelledby="recent-heading" className="mt-10">
      <h2 id="recent-heading" className="text-2xl font-bold tracking-tight">
        Recent tasks
      </h2>
      {tasks.length === 0 ? (
        <p className="mt-2 max-w-[56ch] text-sm leading-relaxed text-muted">
          No task has finished in this session yet. When the hub settles a task, the outcome and
          reason are recorded here.
        </p>
      ) : (
        <ul className="mt-3 border-t border-edge">
          {tasks.slice(0, 5).map((task) => {
            const info = describe(task);
            return (
              <li
                key={`${task.taskId}-${task.updatedAt}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-edge py-2.5 text-sm"
              >
                <span className={`h-2 w-2 shrink-0 self-center rounded-full ${info.tone}`} aria-hidden="true" />
                <span className="font-medium text-foreground">{task.title ?? task.capabilityId ?? 'Task'}</span>
                <span className="font-mono text-[12px] tabular-nums text-muted">{shortId(task.taskId)}</span>
                <span className="ml-auto font-mono text-[12px] tabular-nums text-muted">
                  {info.label}
                  <span className="mx-1.5 text-muted-half" aria-hidden="true">
                    /
                  </span>
                  {timeAgo(task.updatedAt, now)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
