import type { EarningsDaily, EarningsReport, JobsPage, NestJobRow } from '../../shared/types.js';

/**
 * Pure helpers for the Earnings tab (wave 15 bind). AC13 discipline: every
 * number rendered comes from the ledger payloads (`daily[].by_pipeline`,
 * `by_pipeline`, `reward_credits`) — nothing here re-derives amounts, it
 * only groups and formats.
 */

/** A day's earnings split into the two chart series. */
export interface DaySeries {
  p1: number;
  p2: number;
}

/** P1 = bg_remove; P2 = both upscale ids (same grouping the KPI row uses). */
export function seriesOf(capabilityId: string): 'p1' | 'p2' | null {
  if (capabilityId === 'bg_remove') return 'p1';
  if (capabilityId === 'upscale_2x' || capabilityId === 'upscale_4x') return 'p2';
  return null; // unknown capability — never mislabel it as P1/P2
}

/** Stack one day's `by_pipeline` rows into chart segments (0 when empty). */
export function stackDay(day: EarningsDaily): DaySeries {
  const series: DaySeries = { p1: 0, p2: 0 };
  for (const row of day.by_pipeline) {
    const bucket = seriesOf(row.capability_id);
    if (bucket === 'p1') series.p1 += row.earned;
    if (bucket === 'p2') series.p2 += row.earned;
  }
  return series;
}

/** Pipeline split percentages for the KPI tile (rounding per §6.1 display). */
export function splitPercentages(report: EarningsReport): { p1Pct: number; p2Pct: number } {
  let p1 = 0;
  let p2 = 0;
  for (const row of report.by_pipeline) {
    const bucket = seriesOf(row.capability_id);
    if (bucket === 'p1') p1 += row.earned;
    if (bucket === 'p2') p2 += row.earned;
  }
  const total = p1 + p2;
  if (total <= 0) return { p1Pct: 0, p2Pct: 0 };
  const p1Pct = Math.round((p1 / total) * 100);
  return { p1Pct, p2Pct: 100 - p1Pct };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Dec 25` from a `YYYY-MM-DD` string (chart axis / tooltip prefix, E09). */
export function dayLabel(date: string): string {
  const [, month, day] = date.split('-');
  const monthIndex = Number(month) - 1;
  return `${MONTHS[monthIndex] ?? month} ${Number(day)}`;
}

/**
 * Job-history Time cell (§6.3, same rule as the card timestamps): today →
 * `Today 08:13`, otherwise `Dec 24, 17:03` — 24h clock, chat-local.
 */
export function jobTimeLabel(ms: number, now: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  const local = new Date(now);
  const sameDay =
    date.getFullYear() === local.getFullYear() &&
    date.getMonth() === local.getMonth() &&
    date.getDate() === local.getDate();
  if (sameDay) return `Today ${time}`;
  return `${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(date)}, ${time}`;
}

/** Job column (E12): `Background removal` / `Upscale 2×` / `Upscale 4×`. */
export function capabilityJobLabel(capabilityId: string): string {
  if (capabilityId === 'bg_remove') return 'Background removal';
  if (capabilityId === 'upscale_2x') return 'Upscale 2×';
  if (capabilityId === 'upscale_4x') return 'Upscale 4×';
  return capabilityId; // unknown id — show the raw id, never invent copy
}

/**
 * Append a fetched page to the accumulated rows (Load more). Newest first —
 * pages concatenate in fetch order; task_id dedupe guards a hub replay of a
 * row we already have.
 */
export function appendJobs(rows: NestJobRow[], page: JobsPage): NestJobRow[] {
  const seen = new Set(rows.map((row) => row.task_id));
  const fresh = page.jobs.filter((row) => !seen.has(row.task_id));
  return [...rows, ...fresh];
}
