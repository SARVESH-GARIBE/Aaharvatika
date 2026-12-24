import type { BillingCycleView, LedgerEntryType } from "@aaharvatika/shared";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { buttonClass, linkClass } from "../../../components/ui/styles";
import { useToast } from "../../../components/ui/Toast";
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, ClockIcon, ReceiptIcon, RefreshIcon, UndoIcon, UserOffIcon, WalletIcon } from "../../../components/ui/icons";
import { useAccounts, useClosePreview, useCycles, useCycleSummary, usePaymentsToday, useRecentLedger, useRenewals } from "../../../features/billing/billing.queries";
import { RecordPaymentDialog } from "../../../features/billing/LedgerDialogs";
import { Avatar, BillingHeader, LinkTile, Panel, PickStudentDialog, Segmented, daysBetween } from "../../../features/billing/look";
import { formatPaise } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { Amount, BillingGate, ENTRY_LABEL, Failed, formatDay, formatMonth } from "../../../features/billing/ui";

/**
 * The billing workspace's front page. Every figure comes from the server:
 *   POSTED   — the ledger (balances, payments): final, already on student accounts;
 *   PENDING  — what closing the current month would still post (the server's dry run): not yet on any account.
 */
export function BillingOverviewPage() {
  return <BillingGate>{({ messId, mayManage, mayRecord }) => <Overview messId={messId} mayManage={mayManage} mayRecord={mayRecord} />}</BillingGate>;
}

export const cycleBadge = (c: Pick<BillingCycleView, "state">) => (c.state === "OPEN" ? <Badge tone="success">Open</Badge> : <Badge tone="neutral">Closed</Badge>);

const TX_FILTERS = [
  { value: "all", label: "All" },
  { value: "payments", label: "Payments" },
  { value: "charges", label: "Charges" },
  { value: "credits", label: "Credits" },
] as const;
type TxFilter = (typeof TX_FILTERS)[number]["value"];
const TX_GROUP: Record<LedgerEntryType, TxFilter | null> = {
  PAYMENT: "payments",
  REFUND: "payments",
  PLAN_FEE: "charges",
  FEE_PRORATION: "charges",
  ADDON_CHARGE: "charges",
  SKIP_CREDIT: "credits",
  CLOSURE_CREDIT: "credits",
  REDUCTION_CREDIT: "credits",
  ADJUSTMENT: null,
  REVERSAL: null,
};
const TX_ICON: Record<TxFilter | "other", { icon: typeof WalletIcon; tone: string }> = {
  all: { icon: ReceiptIcon, tone: "bg-[#f3ece2] text-[#5b524a]" },
  payments: { icon: WalletIcon, tone: "bg-[#e3efe0] text-leaf-dark" },
  charges: { icon: ArrowUpIcon, tone: "bg-brand-50 text-brand-700" },
  credits: { icon: ArrowDownIcon, tone: "bg-[#fbf0d9] text-[#8a5a12]" },
  other: { icon: UndoIcon, tone: "bg-[#f3ece2] text-[#5b524a]" },
};

type Paying = { memberId: string; studentName: string };

function Overview({ messId, mayManage, mayRecord }: { messId: string; mayManage: boolean; mayRecord: boolean }) {
  const cycles = useCycles(messId);
  const accounts = useAccounts(messId, "all");
  const recent = useRecentLedger(messId, 10);
  const today = usePaymentsToday(messId);
  const renewals = useRenewals(messId);
  const current = cycles.data ? (cycles.data.cycles.find((c) => c.state === "OPEN" && c.periodStart <= cycles.data.businessDate && cycles.data.businessDate <= c.periodEnd) ?? cycles.data.cycles.find((c) => c.state === "OPEN") ?? null) : null;
  const oldestOpen = cycles.data?.cycles.find((c) => c.state === "OPEN") ?? null;
  const summary = useCycleSummary(messId, current?.id ?? null);
  const pending = useClosePreview(messId, oldestOpen?.id ?? null, mayManage);
  const [tx, setTx] = useState<TxFilter>("all");
  const [picking, setPicking] = useState(false);
  const [paying, setPaying] = useState<Paying | null>(null);
  const toast = useToast();
  const businessDate = cycles.data?.businessDate ?? null;

  const dues = (accounts.data?.accounts ?? []).filter((a) => a.balancePaise > 0).sort((a, b) => b.balancePaise - a.balancePaise);
  const topDue = dues[0]?.balancePaise ?? 1;
  const entries = (recent.data?.entries ?? []).filter((e) => tx === "all" || TX_GROUP[e.type] === tx);

  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader
        title="Billing"
        actions={
          mayRecord ? (
            <Button variant="primary" onClick={() => setPicking(true)} disabled={!accounts.data || !businessDate}>
              <WalletIcon className="size-[1.0625rem]" />
              Record payment
            </Button>
          ) : null
        }
      />

      {cycles.isError ? <Failed title="Could not load billing cycles" error={cycles.error} retry={() => void cycles.refetch()} /> : null}
      {accounts.isError ? <Failed title="Could not load student balances" error={accounts.error} retry={() => void accounts.refetch()} /> : null}

      {cycles.isPending || accounts.isPending ? (
        <ListSkeleton label="Loading billing…" rows={3} />
      ) : (
        <>
          <div className="grid gap-[1.375rem] lg:grid-cols-[1.35fr_1fr]">
            <div className="flex min-w-0 flex-col gap-3.5">
              {current && businessDate ? (
                <MonthCard messId={messId} cycle={current} businessDate={businessDate} received={summary.data ? -summary.data.totals.paymentsPaise : null} billed={summary.data ? summary.data.totals.feesPaise + summary.data.totals.addonChargesPaise + summary.data.totals.mealCreditsPaise : null} />
              ) : (
                <section aria-label="Current billing month" className="flex flex-col justify-center gap-3 rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
                  <h2 className="font-display text-2xl font-semibold">No billing month open</h2>
                  <p className="text-sm text-[#e3efe0]">
                    {cycles.data?.nextMonthToOpen ? `Open ${formatMonth(cycles.data.nextMonthToOpen)} to start posting plan fees.` : "Set the billing policy first: a month can only be opened under a policy."}
                  </p>
                  <Link to={cycles.data?.nextMonthToOpen ? billingPaths.cycles(messId) : billingPaths.policy(messId)} className="inline-flex w-fit items-center gap-1.5 rounded-full bg-cream px-4 py-2 text-[0.8125rem] font-semibold text-leaf-dark">
                    {cycles.data?.nextMonthToOpen ? `Open ${formatMonth(cycles.data.nextMonthToOpen)}` : "Set the billing policy"}
                    <ChevronRightIcon className="size-4" />
                  </Link>
                </section>
              )}
              <section aria-label="Totals" className="grid grid-cols-2 gap-3.5">
                <LinkTile label="Outstanding" value={accounts.data ? formatPaise(accounts.data.totals.duePaise) : null} hint={`${dues.length} ${dues.length === 1 ? "student owes" : "students owe"}`} icon={ArrowUpIcon} tone="brand" to={`${billingPaths.accounts(messId)}?status=due`} />
                <LinkTile label="Credit held" value={accounts.data ? formatPaise(accounts.data.totals.creditPaise) : null} hint="Paid in advance" icon={ArrowDownIcon} tone="leaf" to={`${billingPaths.accounts(messId)}?status=credit`} />
                <LinkTile label="Received today" value={today.data ? formatPaise(today.data.payments.amountPaise) : null} hint={today.data ? `${today.data.payments.count} ${today.data.payments.count === 1 ? "payment" : "payments"}` : "Payments today"} icon={WalletIcon} tone="amber" to={billingPaths.accounts(messId)} />
                <LinkTile label="No plan today" value={renewals.data ? renewals.data.summary.withoutSubscription : null} hint="Active students without a plan" icon={UserOffIcon} tone="stone" to={`${billingPaths.subscriptions(messId)}?view=noplan`} />
              </section>
            </div>

            <Panel title={current ? `${formatMonth(current.month).split(" ")[0]} so far` : "This month so far"}>
              {summary.data ? (
                <dl className="divide-y divide-[#f3ece2] text-sm">
                  <Line label="Opening balance" paise={summary.data.totals.openingBalancePaise} />
                  <Line label="Plan fees" paise={summary.data.totals.feesPaise} />
                  <Line label="Add-ons" paise={summary.data.totals.addonChargesPaise} />
                  <Line label="Meal credits" paise={summary.data.totals.mealCreditsPaise} />
                  <Line label="Payments" paise={summary.data.totals.paymentsPaise} />
                  <Line label="Refunds" paise={summary.data.totals.refundsPaise} />
                  <Line label="Corrections" paise={summary.data.totals.correctionsPaise} />
                  <div className="flex items-baseline justify-between gap-3 pt-2.5">
                    <dt className="font-semibold text-charcoal">Balance now</dt>
                    <dd className="font-display text-lg font-semibold">
                      <Amount paise={summary.data.totals.closingBalancePaise} />
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-sm text-[#6b6158]">{current && summary.isPending ? "Loading…" : "Nothing posted yet."}</p>
              )}
              {oldestOpen ? (
                <div className="mt-4 rounded-2xl border border-dashed border-[#d9cbb8] bg-cream px-4 py-3 text-sm">
                  <p className="flex items-center gap-1.5 text-[0.8125rem] font-semibold text-[#5b524a]">
                    <ClockIcon className="size-4" />
                    Waiting to post at month end
                  </p>
                  {pending.data ? (
                    <>
                      <p className="mt-1.5 flex flex-wrap gap-x-4 font-semibold text-charcoal">
                        <span>Charges {formatPaise(pending.data.toPost.chargesPaise)}</span>
                        <span>Credits {formatPaise(pending.data.toPost.creditsPaise)}</span>
                      </p>
                      <p className="mt-1 text-xs text-[#6b6158]">
                        Not yet posted · {formatMonth(oldestOpen.month)} · {pending.data.toPost.count} entries
                        {pending.data.pendingEvents + pending.data.failedEvents > 0 ? ` · ${pending.data.pendingEvents + pending.data.failedEvents} late events waiting` : ""}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1 text-xs text-[#6b6158]">{mayManage ? (pending.isPending ? "Working it out…" : "Not yet posted") : "Only a messwala who manages billing can see this"}</p>
                  )}
                </div>
              ) : null}
            </Panel>
          </div>

          <div className="grid gap-[1.375rem] lg:grid-cols-2">
            <Panel
              title="Students with dues"
              actions={
                <Link to={`${billingPaths.accounts(messId)}?status=due`} className={linkClass}>
                  View all
                </Link>
              }
              bodyClass="pb-2"
            >
              {dues.length > 0 ? (
                <ul className="divide-y divide-[#f3ece2]">
                  {dues.slice(0, 6).map((a) => (
                    <li key={a.memberId} className="flex items-center gap-3 px-5 py-3">
                      <Avatar id={a.memberId} name={a.studentName} />
                      <div className="min-w-0 flex-1">
                        <Link to={billingPaths.account(messId, a.memberId)} className="block truncate text-sm font-semibold text-charcoal hover:text-brand-700">
                          {a.studentName}
                        </Link>
                        <span aria-hidden="true" className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-[#f3ece2]">
                          <span className="block h-full rounded-full bg-brand-600" style={{ width: `${Math.max(6, Math.round((a.balancePaise / topDue) * 100))}%` }} />
                        </span>
                      </div>
                      <span className="text-sm font-semibold tabular-nums text-brand-700">{formatPaise(a.balancePaise)}</span>
                      {mayRecord && businessDate ? (
                        <Button size="xs" onClick={() => setPaying({ memberId: a.memberId, studentName: a.studentName })} aria-label={`Record a payment from ${a.studentName}`}>
                          Record
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-5 pb-3 text-sm text-[#6b6158]">No student owes anything right now.</p>
              )}
            </Panel>

            <Panel title="Recent transactions" actions={<Segmented label="Show transactions" size="sm" options={TX_FILTERS} value={tx} onChange={setTx} />} bodyClass="pb-2">
              {recent.isPending ? (
                <div className="px-5 pb-3">
                  <ListSkeleton label="Loading recent transactions…" rows={2} />
                </div>
              ) : recent.isError ? (
                <div className="px-5 pb-3">
                  <Failed title="Could not load recent transactions" error={recent.error} retry={() => void recent.refetch()} />
                </div>
              ) : recent.data.entries.length === 0 ? (
                <EmptyState title="No ledger entries yet" />
              ) : entries.length === 0 ? (
                <p className="px-5 pb-3 text-sm text-[#6b6158]">None of these among the last {recent.data.entries.length} entries.</p>
              ) : (
                <ul className="divide-y divide-[#f3ece2]">
                  {entries.map((e) => {
                    const look = TX_ICON[TX_GROUP[e.type] ?? "other"];
                    const I = look.icon;
                    return (
                      <li key={e.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                        <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-xl ${look.tone}`}>
                          <I className="size-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <Link to={billingPaths.account(messId, e.memberId)} className="block truncate font-semibold text-charcoal hover:text-brand-700">
                            {e.studentName}
                          </Link>
                          <span className="text-xs text-[#6b6158]">
                            {ENTRY_LABEL[e.type]} · {formatDay(e.postedOn, "short")}
                          </span>
                        </div>
                        <Amount paise={e.amountPaise} signed className="font-semibold tabular-nums" />
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
          </div>
        </>
      )}

      {picking && accounts.data ? (
        <PickStudentDialog
          title="Record a payment"
          submitLabel="Continue"
          students={[...accounts.data.accounts]
            .filter((a) => a.memberStatus !== "WRONG_NUMBER")
            .sort((a, b) => b.balancePaise - a.balancePaise || a.studentName.localeCompare(b.studentName))
            .map((a) => ({ value: a.memberId, label: a.balancePaise > 0 ? `${a.studentName} · owes ${formatPaise(a.balancePaise)}` : a.studentName }))}
          onClose={() => setPicking(false)}
          onPick={(s) => {
            setPicking(false);
            const a = accounts.data.accounts.find((x) => x.memberId === s.value);
            if (a) setPaying({ memberId: a.memberId, studentName: a.studentName });
          }}
        />
      ) : null}
      {paying && businessDate ? (
        <RecordPaymentDialog
          messId={messId}
          memberId={paying.memberId}
          studentName={paying.studentName}
          businessDate={businessDate}
          onClose={() => setPaying(null)}
          onDone={(m) => {
            setPaying(null);
            toast.show("success", m);
          }}
        />
      ) : null}
    </div>
  );
}

function Line({ label, paise }: { label: string; paise: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="text-[#5b524a]">{label}</dt>
      <dd className="tabular-nums">
        <Amount paise={paise} signed={label !== "Opening balance"} />
      </dd>
    </div>
  );
}

function MonthCard({ messId, cycle, businessDate, received, billed }: { messId: string; cycle: BillingCycleView; businessDate: string; received: number | null; billed: number | null }) {
  const left = daysBetween(businessDate, cycle.periodEnd);
  const pct = received !== null && billed !== null && billed > 0 ? Math.min(100, Math.round((received / billed) * 100)) : 0;
  let state: ReactNode = "Open";
  if (left > 0) state = `Open · ${left} ${left === 1 ? "day" : "days"} left`;
  else if (left === 0) state = "Open · last day";
  else state = "Open · ready to close";
  return (
    <section aria-label="Current billing month" className="flex flex-col gap-4 rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-semibold">
            <Link to={billingPaths.cycle(messId, cycle.id)} className="text-white hover:text-white hover:underline">
              {formatMonth(cycle.month)}
            </Link>
          </h2>
          <p className="text-[0.8125rem] text-[#e3efe0]">
            {formatDay(cycle.periodStart, "short")} – {formatDay(cycle.periodEnd, "short")}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-3 py-1 text-xs font-semibold">
          <RefreshIcon className="size-3.5" />
          {state}
        </span>
      </div>
      <div>
        <p className="text-[0.8125rem] text-[#e3efe0]">Received this month</p>
        <p className="font-display text-[clamp(1.375rem,6vw,2.25rem)] leading-tight font-semibold tabular-nums">
          {received !== null ? formatPaise(received) : "—"}
          {billed !== null ? <span className="ml-2 font-sans text-base font-medium text-[#e3efe0]">of {formatPaise(billed)} billed</span> : null}
        </p>
        <div aria-hidden="true" className="mt-3 h-2 overflow-hidden rounded-full bg-white/15">
          <div className="h-full rounded-full bg-cream" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1.5 text-xs text-[#e3efe0]">{billed !== null && billed > 0 ? `${pct}% collected` : "No fees posted yet"}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Link to={billingPaths.cycle(messId, cycle.id)} className={`${buttonClass("secondary", "sm")} border-cream bg-cream text-leaf-dark hover:bg-white`}>
          Month details
          <ChevronRightIcon className="size-4" />
        </Link>
        <span className="text-xs text-[#e3efe0]">Opened by {cycle.openedByName}</span>
      </div>
    </section>
  );
}
