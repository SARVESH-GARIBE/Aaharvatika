import { IMAGES } from "../../lib/images";
import { PERMISSIONS, type MonthlyReportResponse } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { EmptyState } from "../../components/ui/EmptyState";
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { BillingHeader, Panel, Pill } from "../../features/billing/look";
import { formatPaise, formatSigned } from "../../features/billing/money";
import { formatMonth } from "../../features/billing/ui";
import { api, buildUrl } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const dayText = (date: string, o: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", ...o });

/**
 * Messwala only: one month's money (final once the billing month is closed, provisional while it is open), where
 * the accounts stand, meals by day and each student's month, with the full CSV report for every detail.
 */
export function ReportsPage() {
  const { membership } = useMess();
  const { messId } = membership;
  const allowed = can(membership.role, PERMISSIONS.BILLING_VIEW);
  const [params, setParams] = useSearchParams();
  const linked = params.get("month");
  // null: the mess's current month (decided by the server). The chosen month lives in the address (?month=YYYY-MM),
  // so a refresh, the back button and a shared link all show the same month.
  const month = linked && MONTH_RE.test(linked) ? linked : null;
  const setMonth = (value: string) => setParams({ month: value }, { replace: true });
  const report = useQuery({
    queryKey: ["mess", messId, "reports", "monthly", month ?? "current"],
    queryFn: ({ signal }) => api<MonthlyReportResponse>(`/messes/${encodeURIComponent(messId)}/reports/monthly`, { query: { month: month ?? undefined }, signal }),
    enabled: allowed,
  });

  if (!allowed) return <Alert tone="info">Your role cannot see reports.</Alert>;
  const r = report.data;
  const shownMonth = month ?? r?.month ?? "";
  const through = r?.period.throughDate;

  return (
    <div className="space-y-5">
      <BillingHeader
        title="Monthly report"
        description={r ? `${formatMonth(r.month)} · ${through ? (r.period.state === "PAST" ? "the whole month" : `counted up to ${dayText(through, { weekday: "short", day: "numeric", month: "short" })}`) : "nothing has happened yet"}` : undefined}
        actions={
          <>
            <div role="group" aria-label="Choose month" className="inline-flex items-center gap-1 rounded-full border border-[#efe6da] bg-white p-1">
              <button type="button" aria-label="Previous month" disabled={!shownMonth} onClick={() => setMonth(shiftMonth(shownMonth, -1))} className="grid size-9 place-items-center rounded-full text-[#5b524a] hover:bg-[#f3ece2] hover:text-charcoal disabled:opacity-40">
                <ArrowLeftIcon className="size-4" aria-hidden="true" />
              </button>
              <DateInput type="month" aria-label="Month" value={shownMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-9 rounded-full border-0 bg-transparent px-2 text-sm font-semibold text-charcoal focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200" />
              <button type="button" aria-label="Next month" disabled={!shownMonth} onClick={() => setMonth(shiftMonth(shownMonth, 1))} className="grid size-9 place-items-center rounded-full text-[#5b524a] hover:bg-[#f3ece2] hover:text-charcoal disabled:opacity-40">
                <ArrowRightIcon className="size-4" aria-hidden="true" />
              </button>
            </div>
            {r ? (
              <a href={buildUrl(`/messes/${encodeURIComponent(messId)}/reports/monthly.csv`, { month: r.month })} download className={`${buttonClass("primary", "md")} gap-2`}>
                <ArrowDownIcon className="size-4" aria-hidden="true" />
                Download CSV
              </a>
            ) : null}
          </>
        }
      />

      {report.isPending ? (
        <ListSkeleton label="Loading report…" rows={4} />
      ) : report.isError ? (
        <>
          <Alert tone="error">{describeError(report.error).message}</Alert>
          <Button onClick={() => void report.refetch()}>Try again</Button>
        </>
      ) : r ? (
        <Report r={r} messId={messId} />
      ) : null}
    </div>
  );
}

/**
 * Total bill is what was billed in the month, net (fees + add-on charges + meal credits + corrections, as the server
 * totals them: the same "billed (net)" as Analytics); total collection is the cash received (payments). Both come
 * from the server's report; nothing is computed beyond adding its totals.
 */
export function totalBillPaise(t: { feesPaise: number; addonChargesPaise: number; mealCreditsPaise: number; correctionsPaise: number }): number {
  return t.feesPaise + t.addonChargesPaise + t.mealCreditsPaise + t.correctionsPaise;
}

function Report({ r, messId }: { r: MonthlyReportResponse; messId: string }) {
  const b = r.billing;
  return (
    <div className="space-y-5">
      {b ? (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Money b={b} />
          <div className="space-y-5">
            <Standing b={b} messId={messId} />
            <MealTotals r={r} />
          </div>
        </div>
      ) : (
        <>
          <EmptyState title={`No billing for ${formatMonth(r.month)}`} image={IMAGES.emptyStates.emptyPlate} />
          {r.meals.total > 0 ? <MealTotals r={r} /> : null}
        </>
      )}
      {r.meals.days.length > 0 ? <MealsByDay r={r} /> : null}
      {b && b.accounts.length > 0 ? <Accounts b={b} /> : null}
    </div>
  );
}

type Billing = NonNullable<MonthlyReportResponse["billing"]>;

function Money({ b }: { b: Billing }) {
  const t = b.totals;
  const bill = totalBillPaise(t);
  const collected = -t.paymentsPaise;
  const pct = bill > 0 ? Math.round((collected / bill) * 100) : null;
  const moved: Array<[string, number]> = [
    ["Plan fees", t.feesPaise],
    ["Add-on charges", t.addonChargesPaise],
    ["Meal credits", t.mealCreditsPaise],
    ["Payments", t.paymentsPaise],
    ["Refunds", t.refundsPaise],
    ["Corrections", t.correctionsPaise],
  ];
  return (
    <Panel title="The month in money" actions={b.basis === "FROZEN" ? <Pill tone="leaf">Final</Pill> : <Pill tone="amber">Provisional: month still open</Pill>}>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="rounded-[1.25rem] bg-brand-50 px-5 py-4">
          <p className="text-[0.8125rem] font-semibold text-brand-700">Total bill</p>
          <p className="mt-1.5 font-display text-[2rem] leading-none font-semibold tabular-nums text-charcoal">{formatPaise(bill)}</p>
          <p className="mt-2 text-xs text-[#6b6158]">Fees + add-ons − meal credits ± corrections</p>
        </div>
        <div className="rounded-[1.25rem] bg-[#e3efe0] px-5 py-4">
          <p className="text-[0.8125rem] font-semibold text-[#3f6b3a]">Total collection</p>
          <p className="mt-1.5 font-display text-[2rem] leading-none font-semibold tabular-nums text-[#2c4f29]">{formatPaise(collected)}</p>
          <p className="mt-2 text-xs text-[#4f6b4a]">Cash and UPI received{pct !== null ? ` · ${pct}% of the bill` : ""}</p>
        </div>
      </div>
      {pct !== null ? (
        <div role="img" aria-label={`${pct}% of the bill collected`} className="mt-4 h-2 overflow-hidden rounded-full bg-[#f3ece2]">
          <div className="h-full rounded-full bg-[#3f6b3a]" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
        </div>
      ) : null}
      <h3 className="mt-5 mb-1 text-[0.8125rem] font-semibold text-[#5b524a]">How the balance moved</h3>
      <dl aria-label="How the balance moved" className="grid gap-x-8 text-sm sm:grid-cols-2">
        <MoveRow label="Opening balance" value={formatPaise(t.openingBalancePaise)} />
        {moved.map(([label, v]) => (
          <MoveRow key={label} label={label} value={formatSigned(v)} />
        ))}
        <MoveRow label="Closing balance" value={formatPaise(t.closingBalancePaise)} strong />
      </dl>
    </Panel>
  );
}

function MoveRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 border-b border-[#f3ece2] py-2 ${strong ? "font-semibold" : ""}`}>
      <dt className={strong ? "text-charcoal" : "text-[#5b524a]"}>{label}</dt>
      <dd className="font-semibold tabular-nums text-charcoal">{value}</dd>
    </div>
  );
}

function Standing({ b, messId }: { b: Billing; messId: string }) {
  return (
    <Panel title="Where accounts stand">
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="size-2.5 rounded-full bg-brand-600" />
          <p>
            <span className="block font-display text-2xl font-semibold tabular-nums text-brand-700">{formatPaise(b.duePaise)}</span>
            <span className="text-[0.8125rem] text-[#5b524a]">
              owed by {b.studentsOwing} {b.studentsOwing === 1 ? "student" : "students"}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="size-2.5 rounded-full bg-[#3f6b3a]" />
          <p>
            <span className="block font-display text-2xl font-semibold tabular-nums text-[#3f6b3a]">{formatPaise(b.creditPaise)}</span>
            <span className="text-[0.8125rem] text-[#5b524a]">held as credit</span>
          </p>
        </div>
        <Link to={`/m/${messId}/billing/accounts`} className="inline-block pt-1 text-[0.8125rem] font-semibold text-brand-700 hover:underline">
          Open student accounts →
        </Link>
      </div>
    </Panel>
  );
}

function MealTotals({ r }: { r: MonthlyReportResponse }) {
  const m = r.meals;
  return (
    <Panel tone="cream" title={`${m.total.toLocaleString("en-IN")} ${m.total === 1 ? "meal" : "meals"} served`}>
      <dl className="text-sm">
        {m.mealTypes.map((t) => (
          <div key={t.id} className="flex items-baseline justify-between border-b border-[#efe6da] py-2 last:border-b-0">
            <dt className="text-[#5b524a]">{t.name}</dt>
            <dd className="font-semibold tabular-nums">{(m.totals[t.id] ?? 0).toLocaleString("en-IN")}</dd>
          </div>
        ))}
      </dl>
      {m.voided > 0 ? (
        <p className="mt-2 text-xs text-[#6b6158]">
          {m.voided} {m.voided === 1 ? "collection was" : "collections were"} voided and {m.voided === 1 ? "isn't" : "aren't"} counted.
        </p>
      ) : null}
    </Panel>
  );
}

const HEAT = ["bg-cream text-charcoal", "bg-[#dcead7] text-charcoal", "bg-[#8fb487] text-charcoal", "bg-[#3f6b3a] text-white"] as const;
const LEGEND = ["bg-cream border border-[#efe6da]", "bg-[#dcead7]", "bg-[#8fb487]", "bg-[#3f6b3a]"] as const;

/** A month calendar (Monday first); each day is shaded by meals served, darker for more. */
function MealsByDay({ r }: { r: MonthlyReportResponse }) {
  const m = r.meals;
  const max = Math.max(1, ...m.days.map((d) => d.total));
  const counted = new Map(m.days.map((d) => [d.date, d]));
  const lead = (new Date(`${r.period.from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const last = Number(r.period.to.slice(8));
  const dates = Array.from({ length: last }, (_, i) => `${r.month}-${String(i + 1).padStart(2, "0")}`);
  return (
    <Panel
      title="Meals by day"
      actions={
        <span className="flex items-center gap-1.5 text-xs text-[#6b6158]" aria-hidden="true">
          Fewer
          {LEGEND.map((c) => (
            <span key={c} className={`size-3 rounded-[4px] ${c}`} />
          ))}
          More
        </span>
      }
    >
      <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d} aria-hidden="true" className="pb-1 text-center text-xs font-semibold text-[#6b6158]">
            {d}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={`lead-${i}`} aria-hidden="true" />
        ))}
        {dates.map((date) => {
          const d = counted.get(date);
          const n = Number(date.slice(8));
          if (!d) {
            return (
              <div key={date} aria-label={`${dayText(date, { day: "numeric", month: "short" })}: not counted yet`} className="min-h-14 rounded-lg border border-dashed border-[#e6dccd] p-1.5 text-xs sm:min-h-16 sm:rounded-xl sm:p-2 text-[#9a8f84]">
                {n}
              </div>
            );
          }
          const level = d.total === 0 ? 0 : Math.min(3, 1 + Math.floor((d.total / max) * 2.999));
          const breakdown = m.mealTypes.map((t) => `${t.name} ${d.counts[t.id] ?? 0}`).join(", ");
          return (
            <div key={date} title={`${dayText(date, { day: "numeric", month: "short" })}: ${breakdown}`} aria-label={`${dayText(date, { day: "numeric", month: "short" })}: ${d.total} meals${d.total ? ` (${breakdown})` : ""}`} className={`min-h-14 rounded-lg p-1.5 sm:min-h-16 sm:rounded-xl sm:p-2 ${HEAT[level]}`}>
              <span className={`block text-xs ${level === 3 ? "text-white/80" : "text-[#6b6158]"}`}>{n}</span>
              <strong className="block font-display text-[0.9375rem] leading-tight font-semibold tabular-nums whitespace-nowrap sm:text-lg">{d.total === 0 ? "–" : d.total}</strong>
              <span className={`hidden truncate text-[0.6875rem] sm:block ${level === 3 ? "text-white/80" : "text-[#6b6158]"}`}>{d.total === 0 ? "None" : m.mealTypes.map((t) => d.counts[t.id] ?? 0).join(" · ")}</span>
            </div>
          );
        })}
      </div>
      {m.mealTypes.length > 0 ? <p className="mt-3 text-xs text-[#6b6158]">Small numbers are {m.mealTypes.map((t) => t.name.toLowerCase()).join(" · ")}. Hover a day for the full count.</p> : null}
    </Panel>
  );
}

const SHOWN = 6;

function Accounts({ b }: { b: Billing }) {
  const [all, setAll] = useState(false);
  const rows = [...b.accounts].sort((x, y) => y.closingBalancePaise - x.closingBalancePaise);
  const shown = all ? rows : rows.slice(0, SHOWN);
  const th = "px-4 py-2.5 text-right text-xs font-semibold text-[#5b524a]";
  return (
    <Panel title="Student accounts this month" actions={<span className="text-xs text-[#6b6158]">Largest closing balances first</span>} bodyClass="pb-4">
      <div className="overflow-x-auto">
        <table aria-label="Student accounts this month" className="w-full text-sm">
          <thead className="bg-cream">
            <tr>
              <th scope="col" className={`${th} pl-5 text-left`}>
                Student
              </th>
              <th scope="col" className={th}>
                Opening
              </th>
              <th scope="col" className={th}>
                Billed
              </th>
              <th scope="col" className={th}>
                Paid
              </th>
              <th scope="col" className={th}>
                Closing
              </th>
              <th scope="col" className={`${th} pr-5 text-left`}>
                Status
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => {
              const c = a.closingBalancePaise;
              return (
                <tr key={a.memberId} className="border-b border-[#f3ece2] last:border-b-0">
                  <th scope="row" className="py-2.5 pr-4 pl-5 text-left font-semibold">
                    {a.studentName}
                  </th>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatPaise(a.openingBalancePaise)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatPaise(totalBillPaise(a))}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatPaise(-a.paymentsPaise)}</td>
                  <td className={`px-4 py-2.5 text-right font-semibold tabular-nums ${c > 0 ? "text-brand-700" : c < 0 ? "text-[#3f6b3a]" : ""}`}>{formatPaise(c)}</td>
                  <td className="py-2.5 pr-5 pl-4">{c > 0 ? <Pill tone="due">Owes</Pill> : c < 0 ? <Pill tone="leaf">In credit</Pill> : <Pill tone="stone">Settled</Pill>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > SHOWN ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-3 text-xs text-[#6b6158]">
          <span>
            Showing {shown.length} of {rows.length} · the CSV has every account
          </span>
          <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className="text-[0.8125rem] font-semibold text-brand-700 hover:underline">
            {all ? "Show fewer" : "Show all"}
          </button>
        </div>
      ) : null}
    </Panel>
  );
}
