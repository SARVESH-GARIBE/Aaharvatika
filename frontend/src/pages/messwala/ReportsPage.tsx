import { PERMISSIONS, type MonthlyReportResponse, type StatementTotals } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { inputClass, labelClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { formatPaise } from "../../features/billing/money";
import { Amount, formatDay, formatMonth, Section, StatCard } from "../../features/billing/ui";
import { api, buildUrl } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** The statement's own columns, shown as the server sends them (positive = owes, negative = paid or credited). */
const COLUMNS = [
  ["openingBalancePaise", "Opening"],
  ["feesPaise", "Fees"],
  ["mealCreditsPaise", "Meal credits"],
  ["addonChargesPaise", "Add-ons"],
  ["paymentsPaise", "Payments"],
  ["refundsPaise", "Refunds"],
  ["correctionsPaise", "Corrections"],
  ["closingBalancePaise", "Closing"],
] as const satisfies ReadonlyArray<readonly [keyof StatementTotals, string]>;

/**
 * Messwala only: one month's meals served (collections, voids excluded) and money (the billing month's summary:
 * final once the month is closed, provisional while it is open), with a CSV download of the same report.
 */
export function ReportsPage() {
  const { membership } = useMess();
  const { messId } = membership;
  const allowed = can(membership.role, PERMISSIONS.BILLING_VIEW);
  const [params] = useSearchParams();
  const linked = params.get("month");
  // null: the mess's current month (decided by the server); a linked ?month=YYYY-MM opens that month.
  const [month, setMonth] = useState<string | null>(linked && /^\d{4}-(0[1-9]|1[0-2])$/.test(linked) ? linked : null);
  const inputId = useId();
  const report = useQuery({
    queryKey: ["mess", messId, "reports", "monthly", month ?? "current"],
    queryFn: ({ signal }) => api<MonthlyReportResponse>(`/messes/${encodeURIComponent(messId)}/reports/monthly`, { query: { month: month ?? undefined }, signal }),
    enabled: allowed,
  });

  if (!allowed) return <Alert tone="info">Your role cannot see reports.</Alert>;
  const r = report.data;
  const shownMonth = month ?? r?.month ?? "";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Monthly report"
        description="Meals served and money for one month. Download it as a CSV file for a spreadsheet."
        actions={
          r ? (
            <a href={buildUrl(`/messes/${encodeURIComponent(messId)}/reports/monthly.csv`, { month: r.month })} download className="text-sm font-medium text-brand-700 underline">
              Download CSV
            </a>
          ) : null
        }
      />
      <div className="max-w-xs">
        <label htmlFor={inputId} className={labelClass}>
          Month
        </label>
        <input id={inputId} type="month" value={shownMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} className={inputClass} />
      </div>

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

function Report({ r, messId }: { r: MonthlyReportResponse; messId: string }) {
  const b = r.billing;
  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-700">
        {r.period.state === "PAST"
          ? `${formatMonth(r.month)} is complete.`
          : r.period.state === "IN_PROGRESS"
            ? `${formatMonth(r.month)} is in progress: figures up to ${formatDay(r.period.throughDate ?? r.businessDate)}.`
            : `${formatMonth(r.month)} has not started yet.`}
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Meals served">{r.meals.total}</StatCard>
        <StatCard label="Voided collections">{r.meals.voided}</StatCard>
        <StatCard label="Payments received" tone={b?.basis === "LIVE" ? "pending" : "plain"}>
          {b ? formatPaise(-b.totals.paymentsPaise) : "—"}
        </StatCard>
        <StatCard label="Outstanding dues" tone={b?.basis === "LIVE" ? "pending" : "plain"} hint={b ? `${b.studentsOwing} student(s) owe` : undefined}>
          {b ? formatPaise(b.duePaise) : "—"}
        </StatCard>
      </div>

      <Section title="Meals served">
        {r.meals.days.length === 0 ? (
          <p className="text-sm text-slate-600">No days to show yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Meals served by day" className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-slate-600">
                  <th className="px-2 py-2">Date</th>
                  {r.meals.mealTypes.map((t) => (
                    <th key={t.id} className="px-2 py-2 text-right">
                      {t.name}
                    </th>
                  ))}
                  <th className="px-2 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {r.meals.days.map((d) => (
                  <tr key={d.date} className="border-b border-line last:border-0">
                    <td className="px-2 py-1.5">{formatDay(d.date, "short")}</td>
                    {r.meals.mealTypes.map((t) => (
                      <td key={t.id} className="px-2 py-1.5 text-right tabular-nums">
                        {d.counts[t.id] ?? 0}
                      </td>
                    ))}
                    <td className="px-2 py-1.5 text-right font-medium tabular-nums">{d.total}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td className="px-2 py-2">Total</td>
                  {r.meals.mealTypes.map((t) => (
                    <td key={t.id} className="px-2 py-2 text-right tabular-nums">
                      {r.meals.totals[t.id] ?? 0}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-right tabular-nums">{r.meals.total}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Section>

      <Section title="Money">
        {!b ? (
          <p className="text-sm text-slate-600">This month has no billing month, so there are no fees, payments or dues to report.</p>
        ) : (
          <div className="space-y-4">
            <Alert tone={b.basis === "FROZEN" ? "info" : "warning"}>
              {b.basis === "FROZEN"
                ? "Final: the billing month is closed and these figures come from its statements."
                : "Provisional: the billing month is still open, so these figures can still change."}
            </Alert>
            <div className="grid gap-3 sm:grid-cols-3">
              <StatCard label="Fees">{formatPaise(b.totals.feesPaise)}</StatCard>
              <StatCard label="Meal credits">{formatPaise(b.totals.mealCreditsPaise)}</StatCard>
              <StatCard label="Refunds">{formatPaise(b.totals.refundsPaise)}</StatCard>
              <StatCard label="Corrections">{formatPaise(b.totals.correctionsPaise)}</StatCard>
              <StatCard label="Credit held">{formatPaise(b.creditPaise)}</StatCard>
              <StatCard label="Net closing balance">{formatPaise(b.totals.closingBalancePaise)}</StatCard>
            </div>
            {b.accounts.length === 0 ? (
              <p className="text-sm text-slate-600">No student accounts had entries this month.</p>
            ) : (
              <div className="overflow-x-auto">
                <table aria-label="Student accounts" className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-slate-600">
                      <th className="px-2 py-2">Student</th>
                      {COLUMNS.map(([, label]) => (
                        <th key={label} className="px-2 py-2 text-right">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.accounts.map((a) => (
                      <tr key={a.memberId} className="border-b border-line last:border-0">
                        <td className="px-2 py-1.5">
                          <Link to={`/m/${encodeURIComponent(messId)}/billing/accounts/${encodeURIComponent(a.memberId)}`} className="text-brand-700 underline">
                            {a.studentName}
                          </Link>
                        </td>
                        {COLUMNS.map(([key, label]) => (
                          <td key={label} className="px-2 py-1.5 text-right">
                            <Amount paise={a[key]} signed />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}
