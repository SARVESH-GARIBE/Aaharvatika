import { ANALYTICS_GRANULARITIES, PERMISSIONS, type AnalyticsBucket, type AnalyticsGranularity, type AnalyticsResponse } from "@aaharvatika/shared";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ArrowDownIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { analyticsCsvUrl } from "../../features/analytics/analytics.api";
import { CustomRange } from "../../features/analytics/CustomRange";
import { useAnalytics } from "../../features/analytics/analytics.queries";
import { ColumnChart, type ChartSeries } from "../../features/analytics/ColumnChart";
import { compactRupees, countText, growthText, longBucketLabel, rangeText, shiftDay, shortBucketLabel } from "../../features/analytics/format";
import { can } from "../../features/auth/permissions";
import { Avatar, BillingHeader, Panel } from "../../features/billing/look";
import { formatPaise } from "../../features/billing/money";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** The website's greens: light for billed, deep for received, side by side. */
const BILLED = "#AFCFA7";
const RECEIVED = "#3F6B3A";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pillLink = "inline-flex min-h-9 items-center rounded-full border border-[#efe6da] bg-white px-3.5 text-[0.8125rem] font-semibold text-charcoal transition-colors hover:border-brand-200 hover:text-brand-700";
const textLink = "text-[0.8125rem] font-semibold text-brand-700 hover:underline";

/**
 * Messwala-only business analytics: billed vs received, trends, meals by type, students and balances for a chosen
 * period, compared with the period just before it. Every figure is the server's (ledger, collections, memberships);
 * this page formats and charts them and computes nothing financial.
 */
export function AnalyticsPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.BILLING_VIEW)) {
    return (
      <Alert tone="info" title="Analytics">
        Your role cannot see business analytics.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="This mess is not active">
        Analytics are available once this mess is active.
      </Alert>
    );
  }
  return <Analytics messId={membership.messId} />;
}

/** The three periods, each ending on the mess's today (the server's business date). */
const PRESETS: Array<{ label: string; days: number; by?: AnalyticsGranularity }> = [
  { label: "7 days", days: 7 },
  { label: "1 month", days: 30 },
  { label: "12 months", days: 365, by: "month" },
];
const isPreset = (a: AnalyticsResponse) => PRESETS.some((p) => a.range.to === a.businessDate && a.range.from === shiftDay(a.businessDate, -(p.days - 1)));

function Analytics({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const asked = {
    from: DATE_RE.test(params.get("from") ?? "") ? (params.get("from") as string) : undefined,
    to: DATE_RE.test(params.get("to") ?? "") ? (params.get("to") as string) : undefined,
    granularity: (ANALYTICS_GRANULARITIES as readonly string[]).includes(params.get("by") ?? "") ? (params.get("by") as AnalyticsGranularity) : undefined,
  };
  const query = useAnalytics(messId, asked);
  const [selected, setSelected] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const set = (next: { from?: string | undefined; to?: string | undefined; by?: AnalyticsGranularity | undefined }) => {
    setSelected(null);
    const p: Record<string, string> = {};
    if (next.from) p.from = next.from;
    if (next.to) p.to = next.to;
    if (next.by) p.by = next.by;
    setParams(p, { replace: true });
  };

  const a = query.data;
  const custom = a ? customOpen || !isPreset(a) : customOpen;
  return (
    <div className="space-y-5">
      <BillingHeader
        title="Analytics"
        description={a ? `${rangeText(a.range.from, a.range.to)}${a.previous.available ? `, compared with the ${a.range.days} days before` : ". There is no earlier period to compare with yet."}` : undefined}
        actions={
          a ? (
            <>
              <Periods
                a={a}
                custom={custom}
                onPreset={(n) => {
                  setCustomOpen(false);
                  set(n);
                }}
                onCustom={() => setCustomOpen((o) => !o)}
              />
              <a href={analyticsCsvUrl(messId, { from: a.range.from, to: a.range.to, granularity: a.range.granularity })} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#efe6da] bg-white px-[1.125rem] text-sm font-semibold text-charcoal hover:border-brand-200" download>
                <ArrowDownIcon className="size-4" aria-hidden="true" />
                Download CSV
              </a>
            </>
          ) : null
        }
      />

      {a && custom ? <CustomRange from={a.range.from} to={a.range.to} today={a.businessDate} onApply={({ from, to }) => set({ from, to })} /> : null}

      {query.isPending ? (
        <ListSkeleton label="Loading analytics…" rows={4} />
      ) : query.isError && !a ? (
        <div className="space-y-3">
          <Alert tone="error">{describeError(query.error).message}</Alert>
          <Button onClick={() => void query.refetch()}>Try again</Button>
        </div>
      ) : a ? (
        <div className={`space-y-5 transition-opacity ${query.isFetching ? "opacity-60" : ""}`} aria-busy={query.isFetching}>
          {query.isError ? <Alert tone="error">{describeError(query.error).message}</Alert> : null}
          <Kpis a={a} messId={messId} />
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <MoneyChart a={a} selected={selected} onSelect={(k) => setSelected((s) => (s === k ? null : k))} />
            <Breakdown a={a} b={bucket(a, selected)} messId={messId} />
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-3">
            <MealsByType a={a} />
            <Students a={a} selected={selected} onSelect={(k) => setSelected((s) => (s === k ? null : k))} />
            <Dues a={a} messId={messId} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

const bucket = (a: AnalyticsResponse, key: string | null) => a.buckets.find((b) => b.key === key) ?? null;

function Periods({ a, custom, onPreset, onCustom }: { a: AnalyticsResponse; custom: boolean; onPreset: (n: { from?: string; to?: string; by?: AnalyticsGranularity }) => void; onCustom: () => void }) {
  const today = a.businessDate;
  const style = (on: boolean) => `rounded-full px-4 py-1.5 text-[0.8125rem] transition-colors ${on ? "bg-white font-semibold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "font-medium text-[#5b524a] hover:text-charcoal"}`;
  return (
    <div role="group" aria-label="Period" className="inline-flex flex-wrap rounded-full bg-[#f3ece2] p-1">
      {PRESETS.map((p) => {
        const from = shiftDay(today, -(p.days - 1));
        const on = !custom && a.range.to === today && a.range.from === from;
        return (
          <button key={p.label} type="button" aria-pressed={on} onClick={() => onPreset({ from, to: today, ...(p.by ? { by: p.by } : {}) })} className={style(on)}>
            {p.label}
          </button>
        );
      })}
      <button type="button" aria-pressed={custom} onClick={onCustom} className={style(custom)}>
        Custom
      </button>
    </div>
  );
}

/** Up is green, down is amber, no change is stone; nothing comparable shows no chip. */
function DeltaChip({ pct }: { pct: number | null }) {
  const text = growthText(pct);
  if (text === null) return null;
  const tone = pct! > 0 ? "bg-[#e3efe0] text-[#3f6b3a]" : pct! < 0 ? "bg-[#fdf6e9] text-[#845a15]" : "bg-[#f3ece2] text-[#5b524a]";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${tone}`}>{text}</span>;
}

function compareHint(available: boolean, pct: number | null, before: string | null): string {
  if (!available) return "No earlier period";
  if (pct === null || before === null) return "No comparable figure before";
  return `vs ${before} before`;
}

const kpiCard = "grid grid-cols-[minmax(0,1fr)_auto] content-start items-center gap-x-2 gap-y-2 rounded-3xl border border-[#efe6da] bg-white px-5 py-[1.125rem] text-charcoal";

function Kpi({ label, pct, value, hint, to }: { label: string; pct?: number | null; value: ReactNode; hint: ReactNode; to?: string }) {
  const body = (
    <>
      <p className="text-[0.8125rem] font-semibold text-[#5b524a]">{label}</p>
      {pct !== undefined ? <DeltaChip pct={pct} /> : <span />}
      <p className="col-span-2 font-display text-[clamp(1.5rem,6vw,1.875rem)] leading-none font-semibold tabular-nums">{value}</p>
      <p className="col-span-2 text-xs text-[#6b6158]">{hint}</p>
    </>
  );
  return to ? (
    <Link to={to} className={`${kpiCard} transition-shadow hover:shadow-card`}>
      {body}
    </Link>
  ) : (
    <div className={kpiCard}>{body}</div>
  );
}

function Kpis({ a, messId }: { a: AnalyticsResponse; messId: string }) {
  const t = a.totals;
  const p = a.previousTotals;
  const av = a.previous.available;
  return (
    <div role="group" aria-label="Totals" className="grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-3.5">
      <Kpi label="Billed (net)" pct={a.growth.billed} value={formatPaise(t.billedPaise)} hint={compareHint(av, a.growth.billed, p && formatPaise(p.billedPaise))} />
      <Kpi label="Received (cash)" pct={a.growth.received} value={formatPaise(t.receivedPaise)} hint={compareHint(av, a.growth.received, p && formatPaise(p.receivedPaise))} />
      <Kpi label="Outstanding dues" value={formatPaise(a.accounts.duePaise)} hint={`${a.accounts.owing} ${a.accounts.owing === 1 ? "student owes" : "students owe"} · see accounts`} to={`/m/${messId}/billing/accounts`} />
      <Kpi label="Meals served" pct={a.growth.mealsServed} value={countText(t.mealsServed)} hint={compareHint(av, a.growth.mealsServed, p && countText(p.mealsServed))} />
      <Kpi label="Active students" value={countText(a.students.active)} hint={`${a.students.onPlanNow} on a meal plan today`} />
      <Kpi label="New students" pct={a.growth.newStudents} value={countText(t.newStudents)} hint={compareHint(av, a.growth.newStudents, p && countText(p.newStudents))} />
    </div>
  );
}

function chartLabels(a: AnalyticsResponse, selected: string | null, onSelect: (k: string) => void) {
  const g = a.range.granularity;
  return { shortLabel: (b: AnalyticsBucket) => shortBucketLabel(b, g), longLabel: (b: AnalyticsBucket) => longBucketLabel(b, g), selected, onSelect };
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[0.8125rem] text-[#5b524a]">
      <span aria-hidden="true" className="size-2.5 rounded-[3px]" style={{ background: color }} />
      {label}
    </span>
  );
}

function MoneyChart({ a, selected, onSelect }: { a: AnalyticsResponse; selected: string | null; onSelect: (k: string) => void }) {
  const money: ChartSeries[] = useMemo(
    () => [
      { key: "billed", label: "Billed (net)", color: BILLED, value: (b) => b.billedPaise },
      { key: "received", label: "Received (cash)", color: RECEIVED, value: (b) => b.receivedPaise },
    ],
    [],
  );
  const open = a.buckets.some((b) => b.cycleState === "OPEN");
  const unit = a.range.granularity === "month" ? "month" : a.range.granularity === "week" ? "week" : "day";
  return (
    <Panel
      title="Billed and received"
      actions={
        <>
          <Legend color={BILLED} label="Billed (net)" />
          <Legend color={RECEIVED} label="Received (cash)" />
        </>
      }
    >
      <ColumnChart title="Billed vs received" buckets={a.buckets} series={money} format={formatPaise} axisFormat={compactRupees} heightClass="h-56" hideCaption {...chartLabels(a, selected, onSelect)} />
      <p className="mt-2 text-xs text-[#6b6158]">
        Pick a {unit} to see what's behind it.{open ? " A billing cycle in this period is still open, so its figures can change." : ""}
      </p>
    </Panel>
  );
}

function Row({ label, children, strong = false }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1.5 ${strong ? "border-t border-[#efe6da] font-semibold" : ""}`}>
      <dt className="text-[#5b524a]">{label}</dt>
      <dd className="text-right font-semibold tabular-nums text-charcoal">{children}</dd>
    </div>
  );
}

/** Drill-down: one bucket's figures (or the whole period's), with links to the records behind them. */
function Breakdown({ a, b, messId }: { a: AnalyticsResponse; b: AnalyticsBucket | null; messId: string }) {
  const g = a.range.granularity;
  const label = b ? longBucketLabel(b, g) : "Whole period";
  const f = b ?? a.totals;
  return (
    <Panel
      tone="cream"
      title={
        <>
          <span className="block font-sans text-xs font-semibold tracking-[0.04em] text-brand-700 uppercase">Breakdown</span>
          <span className="mt-1 block">{label}</span>
        </>
      }
    >
      <div aria-label={b ? `Breakdown for ${label}` : "Breakdown for the whole period"} className="flex h-full flex-col gap-3 text-sm">
        {b?.cycleState === "OPEN" ? <p className="text-xs text-[#6b6158]">Billing cycle still open: provisional.</p> : null}
        {!b ? <p className="text-xs text-[#6b6158]">Pick a column in the chart for one {g === "month" ? "month" : g === "week" ? "week" : "day"}.</p> : null}
        <dl>
          <Row label="Charges">{formatPaise(f.chargesPaise)}</Row>
          <Row label="Credits">{formatPaise(f.creditsPaise)}</Row>
          <Row label="Adjustments">{formatPaise(f.adjustmentsPaise)}</Row>
          <Row label="Billed (net)" strong>
            {formatPaise(f.billedPaise)}
          </Row>
          <Row label={`Received (${f.paymentCount} ${f.paymentCount === 1 ? "payment" : "payments"})`}>{formatPaise(f.receivedPaise)}</Row>
          <Row label="Refunded">{formatPaise(f.refundedPaise)}</Row>
          <Row label="Net cash" strong>
            {formatPaise(f.netCashPaise)}
          </Row>
        </dl>
        <dl className="border-t border-[#efe6da] pt-1.5">
          {a.mealTypes.map((t) => (
            <Row key={t.id} label={`${t.name} served`}>
              {countText(b ? (b.servedByMeal[t.id] ?? 0) : t.served)}
            </Row>
          ))}
          <Row label="Voided collections">{countText(f.mealsVoided)}</Row>
          <Row label="New students">{countText(f.newStudents)}</Row>
          {b ? <Row label="On a meal plan at the end">{countText(b.onPlanAtEnd)}</Row> : null}
        </dl>
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          {b && g === "day" ? (
            <Link to={`/m/${messId}/collections?date=${b.from}`} className={pillLink}>
              Collections that day
            </Link>
          ) : null}
          {b && g === "month" ? (
            <Link to={`/m/${messId}/reports?month=${b.key}`} className={pillLink}>
              Monthly report
            </Link>
          ) : null}
          <Link to={`/m/${messId}/billing`} className={`${textLink} px-2`}>
            Billing overview →
          </Link>
        </div>
      </div>
    </Panel>
  );
}

/** Each meal type against the previous period, with its share of meals served (a meter list). */
function MealsByType({ a }: { a: AnalyticsResponse }) {
  const total = a.totals.mealsServed;
  return (
    <Panel title="Meals by type">
      <p className="-mt-2 mb-3 text-[0.8125rem] text-[#6b6158]">
        {countText(total)} served · {countText(a.totals.mealsVoided)} voided
      </p>
      {a.mealTypes.length === 0 ? (
        <p className="text-sm text-[#6b6158]">No meal types yet.</p>
      ) : (
        <ul aria-label="Meal performance" className="space-y-3.5">
          {a.mealTypes.map((t) => {
            const share = total > 0 ? Math.round((t.served / total) * 100) : 0;
            return (
              <li key={t.id} className="space-y-1.5">
                <div className="flex items-baseline gap-2 text-sm">
                  <strong className="mr-auto font-semibold">
                    {t.name}
                    {t.archived ? <span className="text-xs font-normal text-[#6b6158]"> (archived)</span> : null}
                  </strong>
                  <span className="tabular-nums">{countText(t.served)}</span>
                  <DeltaChip pct={t.growthPct} />
                </div>
                <div role="img" aria-label={`${share}% of meals served`} className="h-2 overflow-hidden rounded-full bg-[#f3ece2]">
                  <div className="h-full rounded-full bg-[#3f6b3a]" style={{ width: `${share}%` }} />
                </div>
                <p className="text-xs text-[#6b6158]">
                  {share}% of meals · {formatPaise(t.creditsPaise)} credits · {formatPaise(t.addonPaise)} add-ons
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function Students({ a, selected, onSelect }: { a: AnalyticsResponse; selected: string | null; onSelect: (k: string) => void }) {
  const joined = a.totals.newStudents;
  const before = a.previousTotals?.newStudents ?? null;
  const diff = before === null || !a.previous.available ? null : joined - before;
  const noPlan = Math.max(0, a.students.active - a.students.onPlanNow);
  return (
    <Panel title="Students">
      <p className="-mt-2 mb-3 text-[0.8125rem] text-[#6b6158]">
        {countText(a.students.active)} active · {countText(a.students.onPlanNow)} on a meal plan today
      </p>
      <ColumnChart
        title="New students"
        buckets={a.buckets}
        series={[{ key: "new", label: "New students", color: RECEIVED, value: (b) => b.newStudents }]}
        format={countText}
        axisFormat={countText}
        heightClass="h-28"
        hideCaption
        {...chartLabels(a, selected, onSelect)}
      />
      <p className="mt-3 text-sm">
        <strong>{countText(joined)} joined</strong> this period
        {diff !== null ? <span className="text-[#6b6158]"> · {diff === 0 ? "same as" : `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"} than`} the {a.range.days} days before</span> : null}
      </p>
      {noPlan > 0 ? (
        <p className="mt-1 text-[0.8125rem] text-[#6b6158]">
          {noPlan} active {noPlan === 1 ? "student has" : "students have"} no meal plan today.
        </p>
      ) : null}
    </Panel>
  );
}

/** Current balances (all time), not limited to the period. */
function Dues({ a, messId }: { a: AnalyticsResponse; messId: string }) {
  const s = a.accounts;
  return (
    <Panel
      title="Largest dues"
      actions={
        <Link to={`/m/${messId}/billing/accounts`} className={textLink}>
          All accounts →
        </Link>
      }
    >
      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="flex flex-col-reverse rounded-2xl bg-brand-50 px-1 py-2.5">
          <dt className="mt-0.5 text-xs text-[#5b524a]">Owing</dt>
          <dd className="font-display text-[1.375rem] font-semibold text-brand-700">{s.owing}</dd>
        </div>
        <div className="flex flex-col-reverse rounded-2xl bg-[#e3efe0] px-1 py-2.5">
          <dt className="mt-0.5 text-xs text-[#5b524a]">In credit</dt>
          <dd className="font-display text-[1.375rem] font-semibold text-[#3f6b3a]">{s.inCredit}</dd>
        </div>
        <div className="flex flex-col-reverse rounded-2xl bg-[#f3ece2] px-1 py-2.5">
          <dt className="mt-0.5 text-xs text-[#5b524a]">Settled</dt>
          <dd className="font-display text-[1.375rem] font-semibold">{s.settled}</dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-[#6b6158]">
        {formatPaise(s.duePaise)} due · {formatPaise(s.creditPaise)} held as credit · {s.total} accounts
      </p>
      {s.topOwing.length === 0 ? (
        <p className="mt-3 text-sm text-[#6b6158]">Nobody owes anything right now.</p>
      ) : (
        <ul aria-label="Largest dues" className="mt-2">
          {s.topOwing.map((x) => (
            <li key={x.memberId} className="flex items-center gap-2.5 border-b border-[#f3ece2] py-2 text-sm last:border-b-0">
              <Avatar id={x.memberId} name={x.studentName} size="sm" />
              <Link to={`/m/${messId}/billing/accounts/${x.memberId}`} className="mr-auto truncate font-semibold text-charcoal hover:text-brand-700">
                {x.studentName}
              </Link>
              <strong className="tabular-nums text-brand-700">{formatPaise(x.balancePaise)}</strong>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
