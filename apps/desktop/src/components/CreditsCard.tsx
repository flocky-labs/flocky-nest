import type { CreditsSummary } from '../../shared/types.js';
import { timeAgo } from '../format.js';

/**
 * Credits earned (#47): tổng reward tích luỹ phiên này. Hợp đồng
 * task_settled hiện chỉ báo outcome — chưa mang số credits (bổ sung
 * reward_credits thuộc #46), nên thẻ hiển thị theo số task được nhận;
 * nhãn giải thích rõ điều đó thay vì bịa số credits.
 */
export function CreditsCard({
  credits,
  now,
}: {
  credits: CreditsSummary;
  now: number;
}) {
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
        {credits.tasksAccepted}
        <span className="ml-2 align-middle font-body text-sm font-normal text-ink-soft">
          task được nhận
        </span>
      </p>
      <p className="mt-2 max-w-[56ch] text-sm leading-relaxed text-ink-soft">
        Mỗi task được hub nhận sẽ cộng vào đây. Số credits theo từng capability sẽ hiện chính xác
        khi hub gửi kèm reward trong thông báo task_settled.
      </p>
    </section>
  );
}
