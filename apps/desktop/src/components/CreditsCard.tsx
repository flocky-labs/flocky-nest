import type { CreditsSummary } from '../../shared/types.js';
import { timeAgo } from '../format.js';

/**
 * Credits earned (#47 + follow-up j201): tổng reward tích luỹ phiên này.
 * Hub (từ #46) gửi kèm `reward_credits` trong task_settled — khi đã nhận
 * được ít nhất một số thật, hiện tổng credits; nếu chưa (hub cũ), fallback
 * đếm theo số task được nhận thay vì bịa số credits.
 */
export function CreditsCard({
  credits,
  now,
}: {
  credits: CreditsSummary;
  now: number;
}) {
  const hasRealCredits = credits.creditsEarned > 0;
  return (
    <section aria-labelledby="credits-heading" className="mt-10">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="credits-heading" className="text-2xl font-bold tracking-tight">
          Credits earned
        </h2>
        <p className="font-mono text-[12px] tabular-nums text-muted">
          {credits.updatedAt ? `updated ${timeAgo(credits.updatedAt, now)}` : 'no tasks yet'}
        </p>
      </div>
      <p className="mt-3 font-mono text-[2.6rem] leading-none font-medium tabular-nums text-foreground">
        {hasRealCredits ? credits.creditsEarned : credits.tasksAccepted}
        <span className="ml-2 align-middle text-sm font-normal text-muted">
          {hasRealCredits ? 'credits' : 'tasks accepted'}
        </span>
      </p>
      <p className="mt-2 max-w-[56ch] text-sm leading-relaxed text-muted">
        {hasRealCredits
          ? 'Total reward the hub sent along with task_settled notices in this session.'
          : 'Every task the hub accepts adds up here. Per-capability credit totals become exact once the hub includes rewards in task_settled notices.'}
      </p>
    </section>
  );
}
