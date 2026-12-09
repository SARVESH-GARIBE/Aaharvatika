import type { MealAdjustmentView } from "@aaharvatika/shared";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { cardClass, inputClass, labelClass, linkClass } from "../../../components/ui/styles";
import { useToast } from "../../../components/ui/Toast";
import { CancelAdjustmentDialog, RecordAdjustmentDialog } from "../../../features/billing/AdjustmentDialogs";
import { useAccounts, useItems, useMealAdjustments, useSubscriptions } from "../../../features/billing/billing.queries";
import { billingPaths } from "../../../features/billing/paths";
import { ADJUSTMENT_LABEL, ADJUSTMENT_RULE, BillingGate, Failed, formatDay, formatMonth } from "../../../features/billing/ui";
import { useAllMealTypes } from "../../../features/publishing/publishing.queries";
import { AdjustmentList, SubscriptionHistory } from "./AccountsPages";

// ── Subscriptions ──────────────────────────────────────────────────────────────────────────────────────

export function SubscriptionsPage() {
  return <BillingGate>{({ messId }) => <Subscriptions messId={messId} />}</BillingGate>;
}

function Subscriptions({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") === "all" ? "all" : "current";
  const subs = useSubscriptions(messId, null, status);
  const filterId = useId();
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Billing" title="Subscriptions" description="Which plan each student is on, and since when. Assign, change or end a plan from the student's account." />
      <div className={`${cardClass} p-4`}>
        <label htmlFor={filterId} className={labelClass}>
          Show
        </label>
        <select id={filterId} value={status} onChange={(e) => setParams(e.target.value === "all" ? { status: "all" } : {})} className={`${inputClass} max-w-xs`}>
          <option value="current">Current and upcoming</option>
          <option value="all">All, including ended and cancelled</option>
        </select>
      </div>
      {subs.isPending ? (
        <ListSkeleton label="Loading subscriptions…" rows={4} />
      ) : subs.isError ? (
        <Failed title="Could not load subscriptions" error={subs.error} retry={() => void subs.refetch()} />
      ) : subs.data.subscriptions.length === 0 ? (
        <EmptyState title="No subscriptions">Assign a plan from a student&apos;s account.</EmptyState>
      ) : (
        <ul aria-label="Subscriptions" className="divide-y divide-line rounded-lg border border-line bg-white px-4 shadow-card">
          {groupByStudent(subs.data.subscriptions).map(([memberId, list]) => (
            <li key={memberId} className="py-2">
              <Link to={billingPaths.account(messId, memberId)} className={linkClass}>
                {list[0]?.studentName}
              </Link>
              <SubscriptionHistory subs={list} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function groupByStudent<T extends { memberId: string; studentName: string }>(rows: T[]): Array<[string, T[]]> {
  const map = new Map<string, T[]>();
  for (const r of rows) map.set(r.memberId, [...(map.get(r.memberId) ?? []), r]);
  return [...map.entries()].sort((a, b) => (a[1][0]?.studentName ?? "").localeCompare(b[1][0]?.studentName ?? ""));
}

// ── Meal adjustments ───────────────────────────────────────────────────────────────────────────────────

export function MealAdjustmentsPage() {
  return <BillingGate>{({ messId, mayManage }) => <Adjustments messId={messId} mayManage={mayManage} />}</BillingGate>;
}

const monthRange = (month: string) => {
  const start = `${month}-01`;
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return { from: start, to: d.toISOString().slice(0, 10) };
};

function Adjustments({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const clock = useAllMealTypes(messId);
  const [params, setParams] = useSearchParams();
  const asked = params.get("month");
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : (clock.data?.businessDate.slice(0, 7) ?? "");
  const range = month ? monthRange(month) : { from: undefined, to: undefined };
  const list = useMealAdjustments(messId, range, Boolean(month));
  const accounts = useAccounts(messId, "all");
  const items = useItems(messId);
  const [recording, setRecording] = useState(false);
  const [cancelling, setCancelling] = useState<MealAdjustmentView | null>(null);
  const toast = useToast();
  const monthId = useId();
  const done = (m: string) => {
    setRecording(false);
    setCancelling(null);
    toast.show("success", m);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Billing"
        title="Meal adjustments"
        description="Skips, extra items, fewer items, extra meals and guest meals. Credits and charges are posted when the month closes; the server applies the cutoff."
        actions={
          mayManage ? (
            <Button variant="primary" onClick={() => setRecording(true)} disabled={!clock.data || !accounts.data}>
              Record adjustment
            </Button>
          ) : null
        }
      />
      <details className={`${cardClass} p-4 text-sm`}>
        <summary className="cursor-pointer font-semibold">How each adjustment is billed</summary>
        <dl className="mt-3 space-y-2">
          {Object.entries(ADJUSTMENT_RULE).map(([k, rule]) => (
            <div key={k}>
              <dt className="font-medium">{ADJUSTMENT_LABEL[k as keyof typeof ADJUSTMENT_LABEL]}</dt>
              <dd className="text-slate-700">{rule}</dd>
            </div>
          ))}
        </dl>
      </details>
      <div className={`${cardClass} flex flex-wrap items-end gap-4 p-4`}>
        <div>
          <label htmlFor={monthId} className={labelClass}>
            Month
          </label>
          <input id={monthId} type="month" value={month} onChange={(e) => e.target.value && setParams({ month: e.target.value })} className={`${inputClass} w-auto`} />
        </div>
      </div>
      {clock.isPending || (Boolean(month) && list.isPending) ? (
        <ListSkeleton label="Loading meal adjustments…" rows={3} />
      ) : clock.isError || list.isError ? (
        <Failed title="Could not load meal adjustments" error={clock.error ?? list.error} retry={() => (void clock.refetch(), void list.refetch())} />
      ) : !list.data || list.data.items.length === 0 ? (
        <EmptyState title={`No meal adjustments in ${formatMonth(month)}`}>Record a skip, extra or guest meal when a student asks.</EmptyState>
      ) : (
        <div className={`${cardClass} px-4`}>
          <AdjustmentList items={list.data.items} timeZone={list.data.timeZone} onCancel={mayManage ? setCancelling : null} showStudent />
          <p className="py-2 text-xs text-slate-600">
            {list.data.items.length} adjustment(s) from {formatDay(list.data.from, "short")} to {formatDay(list.data.to, "short")}. Prices are per unit, copied when recorded; the
            amounts are posted by the server when the month closes.
          </p>
        </div>
      )}
      {recording && clock.data && accounts.data ? (
        <RecordAdjustmentDialog
          messId={messId}
          students={accounts.data.accounts.filter((a) => a.memberStatus !== "WRONG_NUMBER").map((a) => ({ value: a.memberId, label: a.studentName }))}
          mealOptions={clock.data.items.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name }))}
          items={items.data?.items ?? []}
          businessDate={clock.data.businessDate}
          onClose={() => setRecording(false)}
          onDone={done}
        />
      ) : null}
      {cancelling && list.data ? <CancelAdjustmentDialog messId={messId} adjustment={cancelling} timeZone={list.data.timeZone} onClose={() => setCancelling(null)} onDone={done} /> : null}
    </div>
  );
}
