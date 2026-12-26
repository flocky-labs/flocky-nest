import { useEffect, useMemo, useState } from 'react';
import { getBridge } from '../bridge.js';
import { PipelineBgRemovalIconSmall, PipelineUpscaleIconSmall } from './PipelineIcons.js';
import {
  appendJobs,
  capabilityJobLabel,
  dayLabel,
  jobTimeLabel,
  seriesOf,
  splitPercentages,
  stackDay,
} from '../lib/earnings.js';
import type {
  EarningsDaily,
  EarningsReport,
  EarningsResult,
  NestJobRow,
} from '../../shared/types.js';

/**
 * Earnings tab (UI spec §6, copy deck §7.2 E01–E15 — mọi chuỗi hiển thị lấy
 * nguyên văn từ deck). Wave 15: hub đã có `daily[].by_pipeline` + endpoint
 * `GET /nests/me/jobs` — chart stack 2 segment (P1/P2) và bảng job history
 * bind thật qua bridge. AC13: chỉ render số liệu ledger trả về, KHÔNG
 * recompute phía client (trừ Avg credits / job mà §6.1 định nghĩa là phép
 * chia, và % split hiển thị).
 */

function fmt(n: number): string {
  return String(n);
}

/* ------------------------------------------------------------------ KPI row */

function KpiTile({ label, sub, children }: { label: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border-[1.5px] border-edge bg-well p-4">
      <p className="mono-overline text-muted">{label}</p>
      {children}
      <p className="mt-1 font-mono text-[11px] tabular-nums text-muted">{sub}</p>
    </div>
  );
}

function KpiRow({ report }: { report: EarningsReport }) {
  const { totals } = report;
  const earned7d = totals.earned_7d;
  const jobs7d = report.daily.slice(-7).reduce((sum, day) => sum + day.jobs, 0);
  const avg = totals.jobs_completed > 0 ? totals.earned_all_time / totals.jobs_completed : 0;

  // Cùng nhóm P1/P2 với chart (lib/earnings.ts) — một nguồn cho % split.
  const { p1Pct, p2Pct } = splitPercentages(report);

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <KpiTile label="Total credits earned" sub={`Last 7 days · ${fmt(earned7d)}`}>
        <p className="mt-2 font-mono text-[1.9rem] leading-none font-medium tabular-nums text-foreground">
          {fmt(totals.earned_all_time)}
        </p>
      </KpiTile>
      <KpiTile label="Jobs completed" sub={`Last 7 days · ${fmt(jobs7d)}`}>
        <p className="mt-2 font-mono text-[1.9rem] leading-none font-medium tabular-nums text-foreground">
          {fmt(totals.jobs_completed)}
        </p>
      </KpiTile>
      <KpiTile label="Avg credits / job" sub="Net, all time">
        <p className="mt-2 font-mono text-[1.9rem] leading-none font-medium tabular-nums text-foreground">
          {avg.toFixed(1)}
        </p>
      </KpiTile>
      <KpiTile label="Pipeline split" sub="P1 Background removal · P2 Upscale">
        <p className="mt-2 font-mono text-[1.35rem] leading-none font-medium tabular-nums text-foreground">
          {p1Pct}% · {p2Pct}%
        </p>
        <div
          className="mt-2 flex h-2 w-full max-w-[220px] overflow-hidden rounded"
          role="img"
          aria-label={`Pipeline split: P1 Background removal ${p1Pct}%, P2 Upscale ${p2Pct}%`}
        >
          <div className="bg-p1" style={{ width: `${p1Pct}%` }} />
          <div className="bg-p2" style={{ width: `${p2Pct}%` }} />
        </div>
      </KpiTile>
    </div>
  );
}

/* -------------------------------------------------------------------- chart */

const CHART_W = 660;
const CHART_H = 190;
const PAD_L = 34;
const PAD_R = 10;
const PAD_T = 20;
const PAD_B = 24;
const GAP = 8;
const DAYS = 14;

function topRoundedRect(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, w / 2, h);
  return [
    `M ${x} ${y + h}`,
    `L ${x} ${y + radius}`,
    `Q ${x} ${y} ${x + radius} ${y}`,
    `L ${x + w - radius} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + radius}`,
    `L ${x + w} ${y + h}`,
    'Z',
  ].join(' ');
}

/** One stacked day: P1 sits on the baseline, P2 stacks on top of it. */
function StackedBar({
  x,
  width,
  p1,
  p2,
  niceMax,
  innerH,
  top,
  faded,
}: {
  x: number;
  width: number;
  p1: number;
  p2: number;
  niceMax: number;
  innerH: number;
  top: number;
  faded: boolean;
}) {
  const scale = (v: number) => (v / niceMax) * innerH;
  const h1 = scale(p1);
  const h2 = scale(p2);
  const baseline = top + innerH;
  return (
    <g opacity={faded ? 0.55 : 1}>
      {p1 > 0 ? (
        p2 > 0 ? (
          <rect x={x} y={baseline - h1} width={width} height={h1} className="fill-p1" />
        ) : (
          <path d={topRoundedRect(x, baseline - h1, width, h1, 3)} className="fill-p1" />
        )
      ) : null}
      {p2 > 0 ? (
        <path d={topRoundedRect(x, baseline - h1 - h2, width, h2, 3)} className="fill-p2" />
      ) : null}
    </g>
  );
}

function EarningsChart({ daily }: { daily: EarningsDaily[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => {
    // API zero-fill đủ 14 ngày — thiếu (hub cũ) thì pad đầu để luôn 14 cột.
    const slice = daily.slice(-DAYS);
    const padCount = DAYS - slice.length;
    if (padCount <= 0) return slice;
    const pad: EarningsDaily[] = Array.from({ length: padCount }, () => ({
      date: '',
      earned: 0,
      jobs: 0,
      by_pipeline: [],
    }));
    return [...pad, ...slice];
  }, [daily]);

  const innerW = CHART_W - PAD_L - PAD_R;
  const innerH = CHART_H - PAD_T - PAD_B;
  const barW = (innerW - GAP * (DAYS - 1)) / DAYS;
  const peakValue = Math.max(...days.map((d) => d.earned));
  const niceMax = Math.max(60, Math.ceil(peakValue / 20) * 20);
  const yOf = (v: number) => PAD_T + innerH - (v / niceMax) * innerH;
  const xOf = (i: number) => PAD_L + i * (barW + GAP);

  const peakIndex = days.findIndex((d) => d.earned === peakValue && d.earned > 0);
  const gridlines = useMemo(() => {
    const lines: number[] = [];
    for (let g = 0; g <= niceMax; g += 20) lines.push(g);
    return lines;
  }, [niceMax]);

  const hovered = hover !== null ? days[hover] : null;
  const hoveredSeries = hovered ? stackDay(hovered) : null;
  const takeaway = `Credits earned over the last 14 days: ${days.reduce((s, d) => s + d.earned, 0)} net credits across ${days.reduce((s, d) => s + d.jobs, 0)} jobs.`;

  return (
    <section aria-labelledby="earnings-chart-heading" className="mt-10">
      <h2 id="earnings-chart-heading" className="text-2xl font-bold tracking-tight">
        Credits earned — last 14 days
      </h2>
      <p className="mt-1 text-sm text-muted">Stacked by pipeline · net credits · Today in progress</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block size-2.5 rounded-sm bg-p1" />
          P1 Background removal
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block size-2.5 rounded-sm bg-p2" />
          P2 Upscale
        </span>
      </div>

      <div className="mt-4 overflow-x-auto pb-1">
        <div className="relative min-w-[560px]">
          <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="w-full"
            role="img"
            aria-label={takeaway}
            onMouseLeave={() => setHover(null)}
          >
            {gridlines.map((g) => (
              <g key={g}>
                <line x1={PAD_L} x2={CHART_W - PAD_R} y1={yOf(g)} y2={yOf(g)} className="stroke-edge" strokeWidth="1" />
                <text x={PAD_L - 6} y={yOf(g) + 3.5} textAnchor="end" className="fill-muted font-mono text-[10px] tabular-nums">
                  {g}
                </text>
              </g>
            ))}

            {days.map((day, i) => {
              const isToday = i === DAYS - 1;
              const series = stackDay(day);
              const x = xOf(i);
              return (
                <g key={day.date || `pad-${i}`}>
                  {day.earned > 0 ? (
                    <StackedBar
                      x={x}
                      width={barW}
                      p1={series.p1}
                      p2={series.p2}
                      niceMax={niceMax}
                      innerH={innerH}
                      top={PAD_T}
                      faded={isToday}
                    />
                  ) : (
                    <rect x={x} y={PAD_T + innerH - 2} width={barW} height={2} className="fill-edge" opacity={isToday ? 0.55 : 1} />
                  )}
                  {/* vùng hover trong suốt — trọn cột ngày, cao hơn cả bar */}
                  <rect
                    x={x - GAP / 2}
                    y={PAD_T}
                    width={barW + GAP}
                    height={innerH}
                    fill="transparent"
                    onMouseEnter={() => setHover(i)}
                  />
                  {(i % 2 === 0 || isToday) && day.date ? (
                    <text
                      x={x + barW / 2}
                      y={CHART_H - 6}
                      textAnchor="middle"
                      className={isToday ? 'fill-foreground font-mono text-[10px] font-semibold tabular-nums' : 'fill-muted font-mono text-[10px] tabular-nums'}
                    >
                      {dayLabel(day.date)}
                    </text>
                  ) : null}
                </g>
              );
            })}

            {peakIndex >= 0 ? (
              <g>
                <line
                  x1={xOf(peakIndex) + barW / 2}
                  x2={xOf(peakIndex) + barW / 2}
                  y1={yOf(peakValue) - 4}
                  y2={yOf(peakValue) - 10}
                  className="stroke-muted"
                  strokeWidth="1"
                />
                <text
                  x={xOf(peakIndex) + barW / 2}
                  y={yOf(peakValue) - 14}
                  textAnchor="middle"
                  className="fill-muted font-mono text-[10px] font-semibold tabular-nums"
                >
                  Peak {fmt(peakValue)}
                </text>
              </g>
            ) : null}
          </svg>

          {hover !== null && hovered && hoveredSeries ? (
            <div
              className="pointer-events-none absolute top-1 rounded-sm border border-face-edge bg-face px-2.5 py-1.5 font-mono text-[11px] text-face-fg tabular-nums"
              style={{
                left: `${((xOf(hover) + barW / 2) / CHART_W) * 100}%`,
                transform: 'translateX(-50%)',
              }}
            >
              {hovered.date
                ? hovered.jobs > 0
                  // E09 verbatim: `Dec {d} · P1 {n} · P2 {n} · Total {n}` —
                  // Total luôn từ `day.earned` (ledger truth, AC13).
                  ? `${dayLabel(hovered.date)} · P1 ${fmt(hoveredSeries.p1)} · P2 ${fmt(hoveredSeries.p2)} · Total ${fmt(hovered.earned)}`
                  : `${dayLabel(hovered.date)} · P1 ${fmt(hoveredSeries.p1)} · P2 ${fmt(hoveredSeries.p2)} · Total ${fmt(hovered.earned)} · No jobs`
                : 'No data'}
            </div>
          ) : null}
        </div>
      </div>

      {/* AC13: số liệu chart phải nằm trong element thật, không chỉ tooltip. */}
      <ul className="sr-only">
        {days.map((day, i) => {
          if (!day.date) return <li key={`sr-pad-${i}`}>no data</li>;
          const series = stackDay(day);
          return (
            <li key={`sr-${day.date}`}>
              {`${dayLabel(day.date)}: P1 ${fmt(series.p1)}, P2 ${fmt(series.p2)}, ${fmt(day.earned)} net credits, ${fmt(day.jobs)} jobs`}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------- job history */

const CHIP_BASE = 'inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-[11px] leading-none';
/** Status chip per web spec §4.2: dot 7px; success Done, amber Running pulsing. */
const STATUS_CHIP: Record<NestJobRow['state'], { label: string; dot: string; box: string }> = {
  queued: { label: 'Queued', dot: 'bg-muted', box: 'border-edge text-muted' }, // C04
  running: {
    label: 'Running on a Flocky Nest…', // C05 — single … char
    dot: 'bg-amber fl-dot-pulse',
    box: 'border-amber text-amber-strong',
  },
  done: { label: 'Done', dot: 'bg-led-deep', box: 'border-led-deep text-success' }, // E13
  failed: { label: 'Failed', dot: 'bg-danger', box: 'border-danger text-danger' }, // E13
};

function StatusChip({ state }: { state: NestJobRow['state'] }) {
  const chip = STATUS_CHIP[state];
  return (
    <span className={`${CHIP_BASE} ${chip.box}`}>
      <span aria-hidden="true" className={`inline-block size-[7px] rounded-full ${chip.dot}`} />
      {chip.label}
    </span>
  );
}

function PipelineCell({ capabilityId }: { capabilityId: string }) {
  const series = seriesOf(capabilityId);
  if (series === 'p1') {
    return (
      <span className="flex items-center gap-1.5 text-p1">
        <PipelineBgRemovalIconSmall className="size-4 shrink-0" />
        <span className="font-mono text-[11px] font-semibold tabular-nums">P1</span>
      </span>
    );
  }
  if (series === 'p2') {
    return (
      <span className="flex items-center gap-1.5 text-p2">
        <PipelineUpscaleIconSmall className="size-4 shrink-0" />
        <span className="font-mono text-[11px] font-semibold tabular-nums">P2</span>
      </span>
    );
  }
  // Unknown capability — hiển thị raw id, không tự gán nhãn P1/P2.
  return <span className="font-mono text-[11px] text-muted">{capabilityId}</span>;
}

function JobRow({ job, now }: { job: NestJobRow; now: number }) {
  const inFlight = job.state === 'queued' || job.state === 'running';
  // Credits (net): failed → 0 (muted); in-flight → chưa chốt, để placeholder;
  // done → reward_credits nguyên văn từ ledger.
  const credits = job.state === 'failed' ? '0' : inFlight ? '—' : fmt(job.reward_credits);
  return (
    <tr className="border-t border-edge">
      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[12px] tabular-nums text-foreground">
        {jobTimeLabel(job.settled_at_ms ?? job.created_at_ms, now)}
      </td>
      <td className="px-3 py-2.5">
        <PipelineCell capabilityId={job.capability_id} />
      </td>
      <td className="px-3 py-2.5">
        <span className="block truncate text-[13px] font-medium text-foreground">{capabilityJobLabel(job.capability_id)}</span>
        <span className="block truncate text-[12px] text-muted" title={job.title}>
          {job.title}
        </span>
      </td>
      <td
        className={`whitespace-nowrap px-3 py-2.5 text-right font-mono text-[12px] tabular-nums ${
          job.state === 'failed' || inFlight ? 'text-muted' : 'text-foreground'
        }`}
      >
        {credits}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <StatusChip state={job.state} />
      </td>
    </tr>
  );
}

function JobHistory({ connected }: { connected: boolean }) {
  const bridge = useMemo(() => getBridge(), []);
  const [rows, setRows] = useState<NestJobRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setRows([]);
    setCursor(null);
    bridge
      .getJobs(null)
      .then((res) => {
        if (!alive) return;
        if (res.ok && res.page) {
          setRows(res.page.jobs);
          setCursor(res.page.next_cursor);
          setNow(Date.now());
        } else {
          setError(res.error ?? 'Could not reach the hub.');
        }
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setError('Could not reach the hub.');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [bridge, connected]);

  const loadMore = () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    bridge
      .getJobs(cursor)
      .then((res) => {
        if (!res.ok || !res.page) {
          setError(res.error ?? 'Could not reach the hub.');
        } else {
          const page = res.page;
          setRows((current) => appendJobs(current, page));
          setCursor(page.next_cursor);
          setNow(Date.now());
          setError(null);
        }
        setLoadingMore(false);
      })
      .catch(() => {
        setError('Could not reach the hub.');
        setLoadingMore(false);
      });
  };

  return (
    <section aria-labelledby="earnings-history-heading" className="mt-10">
      <h2 id="earnings-history-heading" className="text-2xl font-bold tracking-tight">
        Job history
      </h2>
      <p className="mt-1 text-sm text-muted">
        Today · credits are net of the 20% platform fee · failed jobs earn 0
      </p>
      {error ? (
        <p role="alert" className="mt-3 rounded-md border-[1.5px] border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {/* table-fixed: cột Status được dành sẵn chỗ cho chip `Running on a
          Flocky Nest…` (C05) — Job co lại, title tự truncate. */}
      <div className="mt-3 overflow-hidden rounded-lg border-[1.5px] border-edge">
        <table className="w-full table-fixed border-collapse text-sm">
          <thead>
            <tr className="bg-well text-left mono-overline text-muted">
              <th scope="col" className="w-[112px] px-3 py-2.5 font-medium">Time</th>
              <th scope="col" className="w-[76px] px-3 py-2.5 font-medium">Pipeline</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Job</th>
              <th scope="col" className="w-[88px] px-3 py-2.5 text-right font-medium">Credits (net)</th>
              <th scope="col" className="w-[220px] px-3 py-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-muted">
                  Loading…
                </td>
              </tr>
            ) : rows.length === 0 && !error ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-muted">
                  No jobs yet.
                </td>
              </tr>
            ) : (
              rows.map((job) => <JobRow key={job.task_id} job={job} now={now} />)
            )}
          </tbody>
        </table>
      </div>
      {cursor && !loading && !error ? (
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="rounded-md border-[1.5px] border-edge px-3 py-1.5 font-mono text-[12px] font-medium text-foreground hover:bg-well disabled:opacity-50"
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
          <span className="font-mono text-[11px] tabular-nums text-muted">
            {fmt(rows.length)} loaded
          </span>
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------- payout card */

function PayoutCard({ report }: { report: EarningsReport }) {
  return (
    <aside aria-labelledby="earnings-payout-heading" className="mt-10 rounded-lg border-[1.5px] border-edge bg-well p-5">
      <h2 id="earnings-payout-heading" className="mono-overline text-muted">
        Payout balance
      </h2>
      <p className="mt-2 font-mono text-[2.2rem] leading-none font-medium tabular-nums text-foreground">
        {fmt(report.balance.available)}
        <span className="ml-2 align-middle font-sans text-sm font-normal text-muted">credits</span>
      </p>
      <p className="mt-3 max-w-[44ch] text-[13px] leading-relaxed text-muted">
        Payouts aren't available yet — the withdrawal mechanism is being finalised. Your balance carries over.
      </p>
    </aside>
  );
}

/* ------------------------------------------------------------------- the tab */

export function EarningsTab({ connected }: { connected: boolean }) {
  const bridge = useMemo(() => getBridge(), []);
  const [result, setResult] = useState<EarningsResult | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    bridge
      .getEarnings()
      .then((next) => {
        if (alive) {
          setResult(next);
          setLoading(false);
        }
      })
      .catch(() => {
        if (alive) {
          setResult({ ok: false, report: null, error: 'Could not reach the hub.' });
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [bridge, connected]);

  const report = result?.ok ? result.report : null;

  return (
    <div className="mt-10 max-w-[960px]">
      <h1 className="text-[1.6rem] leading-tight font-bold tracking-tight">Earnings</h1>
      <p className="mt-1 text-sm text-muted">
        What your Nest earned from pipeline jobs · net of the 20% platform fee
      </p>

      {result && !result.ok && result.error ? (
        <p role="alert" className="mt-5 rounded-md border-[1.5px] border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
          {result.error}
        </p>
      ) : null}
      {loading ? <p className="mt-6 text-sm text-muted">Loading…</p> : null}

      {report ? (
        <>
          <div className="mt-6">
            <KpiRow report={report} />
          </div>
          <EarningsChart daily={report.daily} />
          {/* Wave 15: bảng job giờ full-width — chip C05 `Running on a Flocky
              Nest…` và nhãn E12 phải render verbatim, không truncate; payout
             card xếp dưới (trước đây nằm cột phải, chật cho bảng mới). */}
          <JobHistory connected={connected} />
          <PayoutCard report={report} />
        </>
      ) : null}
    </div>
  );
}
