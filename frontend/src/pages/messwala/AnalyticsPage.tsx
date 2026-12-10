import { ANALYTICS_GRANULARITIES, ANALYTICS_LIMITS, PERMISSIONS, type AnalyticsBucket, type AnalyticsGranularity, type AnalyticsResponse } from "@aaharvatika/shared";
import { useId, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, inputClass, linkClass } from "../../components/ui/styles";
import { analyticsCsvUrl } from "../../features/analytics/analytics.api";
import { useAnalytics } from "../../features/analytics/analytics.queries";
import { ColumnChart, type ChartSeries } from "../../features/analytics/ColumnChart";
import { compactRupees, countText, growthText, longBucketLabel, rangeText, shiftDay, shortBucketLabel } from "../../features/analytics/format";
import { can } from "../../features/auth/permissions";
import { formatPaise } from "../../features/billing/money";
import { Amount, Section, StatCard } from "../../features/billing/ui";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** Validated categorical pair (terracotta / blue): CVD ΔE 26, normal-vision ΔE 31, ≥ 3:1 on white. */
const BILLED = "#c74732";
const RECEIVED = "#257de0";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
      <Alert tone="warning" title="Waiting for approval">
        Analytics are available once this mess has been approved.
      </Alert>
    );
  }
  return <Analytics messId={membership.messId} />;
}

function Analytics({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const asked = {
    from: DATE_RE.test(params.get("from") ?? "") ? (params.get("from") as string) : undefined,
    to: DATE_RE.test(params.get("to") ?? "") ? (params.get("to") as string) : undefined,
    granularity: (ANALYTICS_GRANULARITIES as readonly string[]).includes(params.get("by") ?? "") ? (params.get("by") as AnalyticsGranularity) : undefined,
  };
  const query = useAnalytics(messId, asked);
  const [selected, setSelected] = useState<string | null>(null);
  const set = (next: { from?: string | undefined; to?: string | undefined; by?: AnalyticsGranularity | undefined }) => {
    setSelected(null);
    const p: Record<string, string> = {};
    if (next.from) p.from = next.from;
    if (next.to) p.to = next.to;
    if (next.by) p.by = next.by;
    setParams(p, { replace: true });
  };

  const a = query.data;
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Billing"
        title="Business analytics"
        description="Billed is what students were charged; received is cash. They are shown side by side and never added together."
        actions={
          a ? (
            <a href={analyticsCsvUrl(messId, { from: a.range.from, to: a.range.to, granularity: a.range.granularity })} className={buttonClass("secondary")} download>
              Download CSV
            </a>
          ) : null
        }
      />
      {a ? <Filters a={a} onChange={set} /> : null}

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
          <Notes a={a} />
          <Kpis a={a} messId={messId} />
          <Charts a={a} messId={messId} selected={selected} onSelect={(k) => setSelected((s) => (s === k ? null : k))} />
          <div className="grid gap-5 lg:grid-cols-2">
            <MealPerformance a={a} />
            <Balances a={a} messId={messId} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

const PRESETS: Array<{ label: string; days: number | "month" }> = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "This month", days: "month" },
  { label: "12 months", days: 365 },
];

/** One row above everything it scopes: presets first, then a custom range and grouping. */
function Filters({ a, onChange }: { a: AnalyticsResponse; onChange: (n: { from?: string; to?: string; by?: AnalyticsGranularity }) => void }) {
  const id = useId();
  const today = a.businessDate;
  const presetFrom = (p: (typeof PRESETS)[number]) => (p.days === "month" ? `${today.slice(0, 7)}-01` : shiftDay(today, -(p.days - 1)));
  const [from, setFrom] = useState(a.range.from);
  const [to, setTo] = useState(a.range.to);
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return (
    <div role="group" aria-label="Period" className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-white p-2 shadow-card">
      <div className="flex flex-wrap gap-1">
        {PRESETS.map((p) => {
          const on = a.range.to === today && a.range.from === presetFrom(p);
          return (
            <Button
              key={p.label}
              size="sm"
              variant={on ? "primary" : "ghost"}
              aria-pressed={on}
              onClick={() => {
                const f = presetFrom(p);
                setFrom(f);
                setTo(today);
                onChange({ from: f, to: today });
              }}
            >
              {p.label}
            </Button>
          );
        })}
      </div>
      <form
        className="ml-auto flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onChange({ from, to });
        }}
      >
        <label className="text-xs text-slate-600" htmlFor={`${id}-f`}>
          From
          <input id={`${id}-f`} type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} className={`${inputClass} mt-0.5 block min-h-9 py-0`} />
        </label>
        <label className="text-xs text-slate-600" htmlFor={`${id}-t`}>
          To
          <input id={`${id}-t`} type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} className={`${inputClass} mt-0.5 block min-h-9 py-0`} />
        </label>
        <Button size="sm" type="submit" disabled={!DATE_RE.test(from) || !DATE_RE.test(to) || from > to || days > ANALYTICS_LIMITS.maxDays}>
          Apply
        </Button>
      </form>
      <label className="text-xs text-slate-600" htmlFor={`${id}-g`}>
        Group by
        <select
          id={`${id}-g`}
          value={a.range.granularity}
          onChange={(e) => onChange({ from: a.range.from, to: a.range.to, by: e.target.value as AnalyticsGranularity })}
          className={`${inputClass} mt-0.5 block min-h-9 w-auto py-0 pr-8`}
        >
          <option value="day" disabled={a.range.days > ANALYTICS_LIMITS.maxDailyDays}>
            Day
          </option>
          <option value="week">Week</option>
          <option value="month">Month</option>
        </select>
      </label>
    </div>
  );
}

/** Honest limits of the data, stated once. */
function Notes({ a }: { a: AnalyticsResponse }) {
  const before = a.range.from < a.historySince;
  const open = a.buckets.some((b) => b.cycleState === "OPEN");
  return (
    <div className="space-y-1 text-sm text-slate-600">
      <p>
        {rangeText(a.range.from, a.range.to)} ({a.range.days} {a.range.days === 1 ? "day" : "days"}, mess time {a.timeZone}).{" "}
        {a.previous.available ? `Compared with ${rangeText(a.previous.from, a.previous.to)}${a.previous.partial ? " (only partly covered: the mess started during it)" : ""}.` : "No earlier period to compare with: the mess had not started."}
      </p>
      {before ? <p>The mess started on {rangeText(a.historySince, a.historySince)}; earlier dates show “no data”, not zero.</p> : null}
      {open ? <p>Months whose billing cycle is still open are provisional: more charges and credits can still be posted to them.</p> : null}
    </div>
  );
}

function Delta({ pct, available }: { pct: number | null; available: boolean }) {
  const text = growthText(pct);
  if (!available) return <>No earlier period</>;
  if (text === null) return <>No comparable figure before</>;
  return (
    <span className={pct! > 0 ? "font-medium text-success-700" : pct! < 0 ? "font-medium text-warning-800" : ""}>
      {pct! > 0 ? "▲" : pct! < 0 ? "▼" : ""} {text} vs previous
    </span>
  );
}

function Kpis({ a, messId }: { a: AnalyticsResponse; messId: string }) {
  const t = a.totals;
  const av = a.previous.available;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <StatCard label="Billed (net)" hint={<Delta pct={a.growth.billed} available={av} />}>
        <Amount paise={t.billedPaise} />
      </StatCard>
      <StatCard label="Received (cash)" hint={<Delta pct={a.growth.received} available={av} />}>
        <Amount paise={t.receivedPaise} />
      </StatCard>
      <StatCard label="Outstanding dues" hint={<Link to={`/m/${messId}/billing/accounts`} className={linkClass}>{`${a.accounts.owing} ${a.accounts.owing === 1 ? "student owes" : "students owe"}`}</Link>}>
        <Amount paise={a.accounts.duePaise} />
      </StatCard>
      <StatCard label="Meals served" hint={<Delta pct={a.growth.mealsServed} available={av} />}>
        {countText(t.mealsServed)}
      </StatCard>
      <StatCard label="Active students" hint={`${a.students.onPlanNow} on a meal plan today`}>
        {countText(a.students.active)}
      </StatCard>
      <StatCard label="New students" hint={<Delta pct={a.growth.newStudents} available={av} />}>
        {countText(t.newStudents)}
      </StatCard>
    </div>
  );
}

function Charts({ a, messId, selected, onSelect }: { a: AnalyticsResponse; messId: string; selected: string | null; onSelect: (k: string) => void }) {
  const g = a.range.granularity;
  const labels = { shortLabel: (b: AnalyticsBucket) => shortBucketLabel(b, g), longLabel: (b: AnalyticsBucket) => longBucketLabel(b, g), selected, onSelect };
  const money: ChartSeries[] = useMemo(
    () => [
      { key: "billed", label: "Billed (net)", color: BILLED, value: (b) => b.billedPaise },
      { key: "received", label: "Received (cash)", color: RECEIVED, value: (b) => b.receivedPaise },
    ],
    [],
  );
  const bucket = a.buckets.find((b) => b.key === selected) ?? null;
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="space-y-5">
        <Section title="Money">
          <ColumnChart title="Billed vs received" buckets={a.buckets} series={money} format={formatPaise} axisFormat={compactRupees} {...labels} />
          <p className="mt-2 text-xs text-slate-600">
            Billed is dated when a charge or credit is posted: plan fees are posted when a billing month opens, so billed moves in steps. Received is cash on the day it was recorded; reversed payments are not counted.
          </p>
        </Section>
        <div className="grid gap-5 md:grid-cols-2">
          <Section title="Meals">
            <ColumnChart title="Meals served" buckets={a.buckets} series={[{ key: "served", label: "Meals served", color: BILLED, value: (b) => b.mealsServed }]} format={countText} axisFormat={countText} {...labels} />
          </Section>
          <Section title="Students">
            <ColumnChart title="New students" buckets={a.buckets} series={[{ key: "new", label: "New students", color: BILLED, value: (b) => b.newStudents }]} format={countText} axisFormat={countText} {...labels} />
          </Section>
        </div>
      </div>
      <Section title="Breakdown">
        {bucket ? <BucketDetail a={a} b={bucket} messId={messId} /> : <p className="text-sm text-slate-600">Select a column in any chart to see that {g}’s breakdown.</p>}
      </Section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-slate-600">{label}</dt>
      <dd className="text-right font-medium tabular-nums text-charcoal">{children}</dd>
    </div>
  );
}

/** Drill-down: one bucket's figures, with links to the records behind them. */
function BucketDetail({ a, b, messId }: { a: AnalyticsResponse; b: AnalyticsBucket; messId: string }) {
  const g = a.range.granularity;
  return (
    <div aria-label={`Breakdown for ${longBucketLabel(b, g)}`} className="space-y-3 text-sm">
      <p className="font-semibold text-charcoal">{longBucketLabel(b, g)}</p>
      {b.cycleState === "OPEN" ? <p className="text-xs text-slate-600">Billing cycle still open: provisional.</p> : null}
      <dl className="divide-y divide-line">
        <Row label="Charges">{formatPaise(b.chargesPaise)}</Row>
        <Row label="Credits">{formatPaise(b.creditsPaise)}</Row>
        <Row label="Adjustments">{formatPaise(b.adjustmentsPaise)}</Row>
        <Row label="Billed (net)">{formatPaise(b.billedPaise)}</Row>
        <Row label={`Received (${b.paymentCount} ${b.paymentCount === 1 ? "payment" : "payments"})`}>{formatPaise(b.receivedPaise)}</Row>
        <Row label="Refunded">{formatPaise(b.refundedPaise)}</Row>
        <Row label="Net cash">{formatPaise(b.netCashPaise)}</Row>
      </dl>
      <dl className="divide-y divide-line">
        {a.mealTypes.map((t) => (
          <Row key={t.id} label={`${t.name} served`}>
            {countText(b.servedByMeal[t.id] ?? 0)}
          </Row>
        ))}
        <Row label="Voided collections">{countText(b.mealsVoided)}</Row>
        <Row label="New students">{countText(b.newStudents)}</Row>
        <Row label="On a meal plan at the end">{countText(b.onPlanAtEnd)}</Row>
      </dl>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {g === "day" ? (
          <Link to={`/m/${messId}/collections?date=${b.from}`} className={linkClass}>
            Collections that day
          </Link>
        ) : null}
        {g === "month" ? (
          <Link to={`/m/${messId}/reports?month=${b.key}`} className={linkClass}>
            Monthly report
          </Link>
        ) : null}
        <Link to={`/m/${messId}/billing`} className={linkClass}>
          Billing overview
        </Link>
      </div>
    </div>
  );
}

/** Each meal type against the previous period, with its share of meals served (a meter list). */
function MealPerformance({ a }: { a: AnalyticsResponse }) {
  const total = a.totals.mealsServed;
  return (
    <Section title="Meal performance">
      {a.mealTypes.length === 0 ? (
        <EmptyState title="No meal types" />
      ) : (
        <div className="overflow-x-auto">
          <table aria-label="Meal performance" className="w-full text-left text-sm">
            <thead className="text-xs text-slate-600">
              <tr>
                <th className="py-1.5 pr-2 font-medium">Meal</th>
                <th className="py-1.5 pr-2 text-right font-medium">Served</th>
                <th className="py-1.5 pr-2 font-medium">Share</th>
                <th className="py-1.5 pr-2 text-right font-medium">Change</th>
                <th className="py-1.5 pr-2 text-right font-medium">Credits</th>
                <th className="py-1.5 text-right font-medium">Add-ons</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {a.mealTypes.map((t) => {
                const share = total > 0 ? Math.round((t.served / total) * 100) : 0;
                return (
                  <tr key={t.id}>
                    <td className="py-1.5 pr-2 font-medium">
                      {t.name}
                      {t.archived ? <span className="text-xs font-normal text-slate-500"> (archived)</span> : null}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{countText(t.served)}</td>
                    <td className="py-1.5 pr-2">
                      <span className="flex items-center gap-2" aria-label={`${share}% of meals served`}>
                        <span className="h-2 w-16 rounded-full bg-brand-100">
                          <span className="block h-2 rounded-full bg-brand-600" style={{ width: `${share}%` }} />
                        </span>
                        <span className="text-xs tabular-nums text-slate-600">{share}%</span>
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-slate-700">{growthText(t.growthPct) ?? "—"}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{formatPaise(t.creditsPaise)}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatPaise(t.addonPaise)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-slate-600">“—” means there is no earlier figure to compare with.</p>
        </div>
      )}
    </Section>
  );
}

/** Current balances (all time), not limited to the period. */
function Balances({ a, messId }: { a: AnalyticsResponse; messId: string }) {
  const s = a.accounts;
  return (
    <Section title="Student accounts today" actions={<Link to={`/m/${messId}/billing/accounts`} className={linkClass}>All accounts</Link>}>
      <dl className="grid grid-cols-2 gap-x-4 text-sm sm:grid-cols-4">
        <Row label="Owing">{s.owing}</Row>
        <Row label="In credit">{s.inCredit}</Row>
        <Row label="Settled">{s.settled}</Row>
        <Row label="Accounts">{s.total}</Row>
      </dl>
      <p className="mt-2 text-sm text-slate-700">
        Due <Amount paise={s.duePaise} /> · in credit <Amount paise={s.creditPaise} />
      </p>
      {s.topOwing.length === 0 ? (
        <EmptyState title="No dues">Every student account is settled or in credit.</EmptyState>
      ) : (
        <ul aria-label="Largest dues" className="mt-3 divide-y divide-line rounded-lg border border-line">
          {s.topOwing.map((x) => (
            <li key={x.memberId} className="flex items-center gap-3 px-3 py-2 text-sm">
              <Link to={`/m/${messId}/billing/accounts/${x.memberId}`} className={`${linkClass} font-semibold`}>
                {x.studentName}
              </Link>
              <Amount paise={x.balancePaise} className="ml-auto" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
