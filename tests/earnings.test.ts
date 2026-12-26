/**
 * Wave 15 — pure helpers for the desktop Earnings tab bind
 * (apps/desktop/src/lib/earnings.ts). No network, no hub — grouping and
 * formatting only; every amount in the fixtures mirrors ledger payloads.
 */
import { describe, expect, test } from 'vitest';
import {
  appendJobs,
  capabilityJobLabel,
  dayLabel,
  jobTimeLabel,
  seriesOf,
  splitPercentages,
  stackDay,
} from '../apps/desktop/src/lib/earnings.js';
import type { EarningsDaily, EarningsReport, JobsPage, NestJobRow } from '../apps/desktop/shared/types.js';

function day(date: string, earned: number, jobs: number, by_pipeline: EarningsDaily['by_pipeline'] = []): EarningsDaily {
  return { date, earned, jobs, by_pipeline };
}

describe('seriesOf', () => {
  test('maps the three catalog capabilities to the two series', () => {
    expect(seriesOf('bg_remove')).toBe('p1');
    expect(seriesOf('upscale_2x')).toBe('p2');
    expect(seriesOf('upscale_4x')).toBe('p2');
  });

  test('unknown capability ids map to null — never mislabeled', () => {
    expect(seriesOf('restore_old')).toBeNull();
    expect(seriesOf('')).toBeNull();
  });
});

describe('stackDay', () => {
  test('stacks by_pipeline into p1 bottom / p2 top', () => {
    const d = day('2026-12-24', 35, 3, [
      { capability_id: 'bg_remove', earned: 15, jobs: 2 },
      { capability_id: 'upscale_2x', earned: 12, jobs: 1 },
      { capability_id: 'upscale_4x', earned: 8, jobs: 1 },
    ]);
    expect(stackDay(d)).toEqual({ p1: 15, p2: 20 });
  });

  test('zero-filled day (empty by_pipeline) stacks to zeros', () => {
    expect(stackDay(day('2026-12-20', 0, 0))).toEqual({ p1: 0, p2: 0 });
  });

  test('unknown capability earnings are dropped from segments (not mislabeled)', () => {
    const d = day('2026-12-21', 9, 1, [
      { capability_id: 'bg_remove', earned: 4, jobs: 1 },
      { capability_id: 'mystery', earned: 5, jobs: 1 },
    ]);
    expect(stackDay(d)).toEqual({ p1: 4, p2: 0 });
  });
});

describe('splitPercentages', () => {
  const report = (by_pipeline: EarningsReport['by_pipeline']): EarningsReport =>
    ({
      totals: { earned_all_time: 0, earned_7d: 0, jobs_completed: 0, jobs_failed: 0 },
      by_pipeline,
      daily: [],
      balance: { available: 0, pending: 0 },
      payout_history: [],
    }) as EarningsReport;

  test('splits 100 across the two series with complement rounding', () => {
    const { p1Pct, p2Pct } = splitPercentages(
      report([
        { capability_id: 'bg_remove', earned: 7, jobs: 1 },
        { capability_id: 'upscale_2x', earned: 3, jobs: 1 },
      ]),
    );
    expect(p1Pct).toBe(70);
    expect(p2Pct).toBe(30);
  });

  test('rounding keeps p1 + p2 = 100 (e.g. 1/3 split)', () => {
    const { p1Pct, p2Pct } = splitPercentages(
      report([
        { capability_id: 'bg_remove', earned: 1, jobs: 1 },
        { capability_id: 'upscale_4x', earned: 2, jobs: 1 },
      ]),
    );
    expect(p1Pct + p2Pct).toBe(100);
  });

  test('no earnings → 0% / 0%', () => {
    expect(splitPercentages(report([]))).toEqual({ p1Pct: 0, p2Pct: 0 });
  });
});

describe('dayLabel', () => {
  test('formats YYYY-MM-DD as `Dec 24`', () => {
    expect(dayLabel('2026-12-24')).toBe('Dec 24');
    expect(dayLabel('2026-01-05')).toBe('Jan 5');
  });
});

describe('jobTimeLabel', () => {
  const now = new Date('2026-12-24T17:00:00').getTime();

  test('same-day settle → `Today HH:MM` (24h clock)', () => {
    expect(jobTimeLabel(new Date('2026-12-24T08:13:00').getTime(), now)).toBe('Today 08:13');
  });

  test('earlier day → `Dec 24, 17:03`', () => {
    expect(jobTimeLabel(new Date('2026-12-23T17:03:00').getTime(), now)).toBe('Dec 23, 17:03');
    expect(jobTimeLabel(new Date('2026-11-01T00:30:00').getTime(), now)).toBe('Nov 1, 00:30');
  });

  test('invalid timestamp → empty string, never NaN', () => {
    expect(jobTimeLabel(Number.NaN, now)).toBe('');
  });
});

describe('capabilityJobLabel', () => {
  test('E12 deck labels verbatim', () => {
    expect(capabilityJobLabel('bg_remove')).toBe('Background removal');
    expect(capabilityJobLabel('upscale_2x')).toBe('Upscale 2×');
    expect(capabilityJobLabel('upscale_4x')).toBe('Upscale 4×');
  });

  test('unknown id falls back to the raw id — no invented copy', () => {
    expect(capabilityJobLabel('restore_old')).toBe('restore_old');
  });
});

function job(overrides: Partial<NestJobRow>): NestJobRow {
  return {
    task_id: 't_01',
    capability_id: 'bg_remove',
    title: 'Portrait subject cut',
    status: 'succeeded',
    state: 'done',
    nest_id: 'nest_01',
    price_credits: 10,
    reward_credits: 8,
    created_at_ms: 1_000,
    settled_at_ms: 2_000,
    ...overrides,
  };
}

describe('appendJobs', () => {
  const page = (jobs: NestJobRow[], next_cursor: string | null): JobsPage => ({ jobs, next_cursor });

  test('concatenates pages newest-first, in fetch order', () => {
    const first = [job({ task_id: 't_2' })];
    const second = [job({ task_id: 't_1' })];
    expect(appendJobs(first, page(second, null)).map((r) => r.task_id)).toEqual(['t_2', 't_1']);
  });

  test('dedupes a hub replay of an already-loaded row', () => {
    const loaded = [job({ task_id: 't_2' }), job({ task_id: 't_1' })];
    const replay = page([job({ task_id: 't_1' }), job({ task_id: 't_0' })], null);
    expect(appendJobs(loaded, replay).map((r) => r.task_id)).toEqual(['t_2', 't_1', 't_0']);
  });

  test('empty page appends nothing', () => {
    const loaded = [job({ task_id: 't_1' })];
    expect(appendJobs(loaded, page([], null))).toEqual(loaded);
  });
});
