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
        <h2 id="credits-heading" className="font-display text-2xl">
          Credits earned
        </h2>
        <p className="text-sm text-ink-soft">
          {credits.updatedAt ? `cập nhật ${timeAgo(credits.updatedAt, now)}` : 'chưa có task nào'}
        </p>
      </div>
      <p className="mt-3 font-display text-[2.6rem] leading-none font-medium text-ink">
        {hasRealCredits ? credits.creditsEarned : credits.tasksAccepted}
        <span className="ml-2 align-middle font-body text-sm font-normal text-ink-soft">
          {hasRealCredits ? 'credits' : 'task được nhận'}
        </span>
      </p>
      <p className="mt-2 max-w-[56ch] text-sm leading-relaxed text-ink-soft">
        {hasRealCredits
          ? 'Tổng reward hub gửi kèm trong thông báo task_settled của phiên này.'
          : 'Mỗi task được hub nhận sẽ cộng vào đây. Số credits theo từng capability sẽ hiện chính xác khi hub gửi kèm reward trong thông báo task_settled.'}
      </p>
    </section>
  );
}
