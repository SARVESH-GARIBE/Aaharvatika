import type { BillingCycleView } from "@aaharvatika/shared";
import { Link } from "react-router";
import { Badge } from "../../../components/ui/Badge";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { buttonClass, linkClass } from "../../../components/ui/styles";
import { useAccounts, useClosePreview, useCycles, useCycleSummary, useRecentLedger } from "../../../features/billing/billing.queries";
import { formatPaise } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { Amount, BillingGate, Failed, ENTRY_LABEL, Section, StatCard, formatDay, formatMonth } from "../../../features/billing/ui";

/**
 * The billing workspace's front page. Every figure comes from the server:
 *   POSTED   — the ledger (balances, payments): final, already on student accounts;
 *   PENDING  — what closing the current month would still post (the server's dry run): not yet on any account.
 */
export function BillingOverviewPage() {
  return <BillingGate>{({ messId, mayManage }) => <Overview messId={messId} mayManage={mayManage} />}</BillingGate>;
}

export const cycleBadge = (c: Pick<BillingCycleView, "state">) => (c.state === "OPEN" ? <Badge tone="success">Open</Badge> : <Badge tone="neutral">Closed</Badge>);

function Overview({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const cycles = useCycles(messId);
  const accounts = useAccounts(messId, "all");
  const recent = useRecentLedger(messId, 10);
  const current = cycles.data ? (cycles.data.cycles.find((c) => c.state === "OPEN" && c.periodStart <= cycles.data.businessDate && cycles.data.businessDate <= c.periodEnd) ?? cycles.data.cycles.find((c) => c.state === "OPEN") ?? null) : null;
  const oldestOpen = cycles.data?.cycles.find((c) => c.state === "OPEN") ?? null;
  const summary = useCycleSummary(messId, current?.id ?? null);
  const pending = useClosePreview(messId, oldestOpen?.id ?? null, mayManage);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Billing"
        title="Billing overview"
        description="Posted amounts are final and already on student accounts. Pending settlement is what closing the month would still post."
        actions={
          <>
            <Link to={billingPaths.accounts(messId)} className={buttonClass("primary", "sm")}>
              Student accounts
            </Link>
            <Link to={billingPaths.cycles(messId)} className={buttonClass("secondary", "sm")}>
              Billing cycles
            </Link>
          </>
        }
      />

      {cycles.isError ? <Failed title="Could not load billing cycles" error={cycles.error} retry={() => void cycles.refetch()} /> : null}
      {accounts.isError ? <Failed title="Could not load student balances" error={accounts.error} retry={() => void accounts.refetch()} /> : null}

      {cycles.isPending || accounts.isPending ? (
        <ListSkeleton label="Loading billing…" rows={3} />
      ) : (
        <>
          <section aria-label="Totals" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Outstanding (posted)" hint="Total owed by students with dues">
              {accounts.data ? formatPaise(accounts.data.totals.duePaise) : "—"}
            </StatCard>
            <StatCard label="Credit held (posted)" hint="Paid in advance by students">
              {accounts.data ? formatPaise(accounts.data.totals.creditPaise) : "—"}
            </StatCard>
            <StatCard label={current ? `Payments received · ${formatMonth(current.month)}` : "Payments received"} hint={current ? "Posted in this billing month" : "Open a billing month to see this"}>
              {summary.data ? formatPaise(-summary.data.totals.paymentsPaise) : current && summary.isPending ? "…" : "—"}
            </StatCard>
            <StatCard
              label="Pending settlement"
              tone="pending"
              hint={
                oldestOpen ? (
                  pending.data ? (
                    <>
                      Not yet posted · {formatMonth(oldestOpen.month)} · {pending.data.toPost.count} entries
                      {pending.data.pendingEvents + pending.data.failedEvents > 0 ? ` · ${pending.data.pendingEvents + pending.data.failedEvents} late events waiting` : ""}
                    </>
                  ) : mayManage ? (
                    "Not yet posted"
                  ) : (
                    "Only a messwala who manages billing can see this"
                  )
                ) : (
                  "No open billing month"
                )
              }
            >
              {pending.data ? (
                <span className="flex flex-wrap gap-x-3 text-base">
                  <span>Charges {formatPaise(pending.data.toPost.chargesPaise)}</span>
                  <span>Credits {formatPaise(pending.data.toPost.creditsPaise)}</span>
                </span>
              ) : oldestOpen && pending.isPending && mayManage ? (
                "…"
              ) : (
                "—"
              )}
            </StatCard>
          </section>

          <Section
            title="Current billing cycle"
            actions={
              <Link to={billingPaths.cycles(messId)} className={linkClass}>
                All cycles →
              </Link>
            }
          >
            {!cycles.data || cycles.data.cycles.length === 0 ? (
              <p className="text-sm text-slate-600">
                No billing month has been opened yet.{" "}
                {cycles.data?.nextMonthToOpen ? (
                  <Link to={billingPaths.cycles(messId)} className={linkClass}>
                    Open {formatMonth(cycles.data.nextMonthToOpen)}
                  </Link>
                ) : (
                  <Link to={billingPaths.policy(messId)} className={linkClass}>
                    Set up the billing policy first
                  </Link>
                )}
              </p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {cycles.data.cycles
                  .filter((c) => c.state === "OPEN")
                  .map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
                      <Link to={billingPaths.cycle(messId, c.id)} className={`${linkClass} font-semibold`}>
                        {formatMonth(c.month)}
                      </Link>
                      {cycleBadge(c)}
                      <span className="text-slate-600">
                        {formatDay(c.periodStart, "short")} – {formatDay(c.periodEnd, "short")}
                      </span>
                      {c.id === current?.id ? <Badge tone="brand">Current</Badge> : null}
                    </li>
                  ))}
              </ul>
            )}
          </Section>

          <div className="grid gap-5 lg:grid-cols-2">
            <Section
              title="Students with dues"
              actions={
                <Link to={`${billingPaths.accounts(messId)}?status=due`} className={linkClass}>
                  All →
                </Link>
              }
            >
              {accounts.data && accounts.data.accounts.filter((a) => a.balancePaise > 0).length > 0 ? (
                <ul className="divide-y divide-line text-sm">
                  {accounts.data.accounts
                    .filter((a) => a.balancePaise > 0)
                    .sort((a, b) => b.balancePaise - a.balancePaise)
                    .slice(0, 8)
                    .map((a) => (
                      <li key={a.memberId} className="flex items-center justify-between gap-3 py-2">
                        <Link to={billingPaths.account(messId, a.memberId)} className={linkClass}>
                          {a.studentName}
                        </Link>
                        <Amount paise={a.balancePaise} />
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-600">No student owes anything right now.</p>
              )}
            </Section>

            <Section title="Recent transactions">
              {recent.isPending ? (
                <ListSkeleton label="Loading recent transactions…" rows={2} />
              ) : recent.isError ? (
                <Failed title="Could not load recent transactions" error={recent.error} retry={() => void recent.refetch()} />
              ) : recent.data.entries.length === 0 ? (
                <EmptyState title="No ledger entries yet">Fees, payments and credits appear here once posted.</EmptyState>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {recent.data.entries.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                      <Link to={billingPaths.account(messId, e.memberId)} className={`${linkClass} min-w-0`}>
                        {e.studentName}
                      </Link>
                      <span className="text-slate-700">{ENTRY_LABEL[e.type]}</span>
                      <span className="text-xs text-slate-600">{formatDay(e.postedOn, "short")}</span>
                      <Amount paise={e.amountPaise} signed className="ml-auto" />
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </>
      )}
    </div>
  );
}
