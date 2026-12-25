import { useEffect, useMemo, useState } from 'react';
import { getBridge } from '../bridge.js';
import type { EarningsReport, EarningsResult } from '../../shared/types.js';

/**
 * Earnings tab (UI spec §6, copy deck §7.2 E01–E15 — mọi chuỗi hiển thị lấy
 * nguyên văn từ deck). Dữ liệu từ GET /nests/me/earnings qua bridge — AC13:
 * chỉ render số liệu ledger trả về, KHÔNG recompute phía client (trừ Avg
 * credits / job mà §6.1 định nghĩa là phép chia, và % split hiển thị).
 *
 * Gap đã biết (báo Alex/Max): hub chưa có per-job endpoint (bảng 6.3 render
 * empty state) và `daily` không mang split P1/P2 (tooltip/chart hiện total).
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayLabel(date: string): string {
  const [, month, day] = date.split('-');
  const monthIndex = Number(month) - 1;
  return `${MONTHS[monthIndex] ?? month} ${Number(day)}`;
}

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
  const { totals, by_pipeline: byPipeline } = report;
  const earned7d = totals.earned_7d;
  const jobs7d = report.daily.slice(-7).reduce((sum, day) => sum + day.jobs, 0);
  const avg = totals.jobs_completed > 0 ? totals.earned_all_time / totals.jobs_completed : 0;

  const p1 = byPipeline.find((row) => row.capability_id === 'bg_remove')?.earned ?? 0;
  const p2 =
    byPipeline
      .filter((row) => row.capability_id === 'upscale_2x' || row.capability_id === 'upscale_4x')
      .reduce((sum, row) => sum + row.earned, 0) ?? 0;
  const splitTotal = p1 + p2;
  const p1Pct = splitTotal > 0 ? Math.round((p1 / splitTotal) * 100) : 0;
  const p2Pct = splitTotal > 0 ? 100 - p1Pct : 0;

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

function EarningsChart({ daily }: { daily: EarningsReport['daily'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => {
    // API zero-fill đủ 14 ngày — thiếu (hub cũ) thì pad đầu để luôn 14 cột.
    const slice = daily.slice(-DAYS);
    const padCount = DAYS - slice.length;
    if (padCount <= 0) return slice;
    const pad = Array.from({ length: padCount }, () => ({ date: '', earned: 0, jobs: 0 }));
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
              const barH = day.earned > 0 ? ((day.earned / niceMax) * innerH) : 0;
              const x = xOf(i);
              return (
                <g key={day.date || `pad-${i}`}>
                  {day.earned > 0 ? (
                    <path
                      d={topRoundedRect(x, yOf(day.earned), barW, barH, 3)}
                      className="fill-p1"
                      opacity={isToday ? 0.55 : 1}
                    />
                  ) : (
                    <rect x={x} y={PAD_T + innerH - 2} width={barW} height={2} className="fill-edge" />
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

          {hover !== null && hovered ? (
            <div
              className="pointer-events-none absolute top-1 rounded-sm border border-face-edge bg-face px-2.5 py-1.5 font-mono text-[11px] text-face-fg tabular-nums"
              style={{
                left: `${((xOf(hover) + barW / 2) / CHART_W) * 100}%`,
                transform: 'translateX(-50%)',
              }}
            >
              {hovered.date
                ? hovered.jobs > 0
                  // Gap API: daily không mang split P1/P2 — hiện total, bổ sung khi
                  // hub thêm by_pipeline vào daily (PR flocky-api riêng, Max gate).
                  ? `${dayLabel(hovered.date)} · Total ${fmt(hovered.earned)}`
                  : `${dayLabel(hovered.date)} · Total 0 · No jobs`
                : 'No data'}
            </div>
          ) : null}
        </div>
      </div>

      {/* AC13: số liệu chart phải nằm trong element thật, không chỉ tooltip. */}
      <ul className="sr-only">
        {days.map((day) => (
          <li key={`sr-${day.date || 'pad'}`}>
            {day.date ? `${dayLabel(day.date)}: ${fmt(day.earned)} net credits, ${fmt(day.jobs)} jobs` : 'no data'}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------- job history */

function JobHistory() {
  // Gap API (AC14): hub chưa có per-job endpoint — GET /nests/me/earnings chỉ có
  // aggregate. Render empty state; bảng thật đợi hub thêm GET /nests/me/jobs.
  return (
    <section aria-labelledby="earnings-history-heading" className="mt-10">
      <h2 id="earnings-history-heading" className="text-2xl font-bold tracking-tight">
        Job history
      </h2>
      <p className="mt-1 text-sm text-muted">
        Today · credits are net of the 20% platform fee · failed jobs earn 0
      </p>
      <div className="mt-3 overflow-hidden rounded-lg border-[1.5px] border-edge">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-well text-left mono-overline text-muted">
              <th scope="col" className="px-4 py-2.5 font-medium">Time</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Pipeline</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Job</th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">Credits (net)</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={5} className="px-4 py-6 text-center text-muted">
                No jobs yet.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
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
          <div className="lg:flex lg:items-start lg:gap-10">
            <div className="min-w-0 flex-1">
              <JobHistory />
            </div>
            <div className="min-w-0 lg:w-[300px] lg:flex-none">
              <PayoutCard report={report} />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
