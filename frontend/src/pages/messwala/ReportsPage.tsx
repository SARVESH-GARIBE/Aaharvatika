import { IMAGES } from "../../lib/images";
import { PERMISSIONS, type MonthlyReportResponse } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, inputClass, labelClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { formatPaise } from "../../features/billing/money";
import { formatMonth, StatCard } from "../../features/billing/ui";
import { api, buildUrl } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";
import { DateInput } from "../../components/ui/DateInput";

/**
 * Messwala only: one month's total bill and total collection (final once the billing month is closed, provisional
 * while it is open), with the full CSV report for the details.
 */
export function ReportsPage() {
  const { membership } = useMess();
  const { messId } = membership;
  const allowed = can(membership.role, PERMISSIONS.BILLING_VIEW);
  const [params, setParams] = useSearchParams();
  const linked = params.get("month");
  // null: the mess's current month (decided by the server). The chosen month lives in the address (?month=YYYY-MM),
  // so a refresh, the back button and a shared link all show the same month.
  const month = linked && /^\d{4}-(0[1-9]|1[0-2])$/.test(linked) ? linked : null;
  const setMonth = (value: string) => setParams({ month: value }, { replace: true });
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
        actions={
          r ? (
            <a href={buildUrl(`/messes/${encodeURIComponent(messId)}/reports/monthly.csv`, { month: r.month })} download className={buttonClass("secondary", "sm")}>
              Download CSV
            </a>
          ) : null
        }
      />
      <div className="max-w-56">
        <label htmlFor={inputId} className={labelClass}>
          Month
        </label>
        <DateInput id={inputId} type="month" value={shownMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} className={inputClass} />
      </div>

      {report.isPending ? (
        <ListSkeleton label="Loading report…" rows={4} />
      ) : report.isError ? (
        <>
          <Alert tone="error">{describeError(report.error).message}</Alert>
          <Button onClick={() => void report.refetch()}>Try again</Button>
        </>
      ) : r ? (
        <Report r={r} />
      ) : null}
    </div>
  );
}

/**
 * The month in two figures. Total bill is what was billed in the month, net (fees + add-on charges + meal credits +
 * corrections, as the server totals them: the same "billed (net)" as Analytics); total collection is the cash
 * received (payments). Both come from the server's report; nothing is computed beyond adding its totals.
 */
export function totalBillPaise(t: { feesPaise: number; addonChargesPaise: number; mealCreditsPaise: number; correctionsPaise: number }): number {
  return t.feesPaise + t.addonChargesPaise + t.mealCreditsPaise + t.correctionsPaise;
}

function Report({ r }: { r: MonthlyReportResponse }) {
  const b = r.billing;
  if (!b) return <EmptyState title={`No billing for ${formatMonth(r.month)}`} image={IMAGES.emptyStates.emptyPlate} />;
  const tone = b.basis === "FROZEN" ? "plain" : "pending";
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <StatCard label="Total bill" tone={tone}>
          {formatPaise(totalBillPaise(b.totals))}
        </StatCard>
        <StatCard label="Total collection" tone={tone}>
          {formatPaise(-b.totals.paymentsPaise)}
        </StatCard>
      </div>
      <Badge tone={b.basis === "FROZEN" ? "success" : "warning"}>{b.basis === "FROZEN" ? "Final" : "Provisional: month still open"}</Badge>
    </div>
  );
}
