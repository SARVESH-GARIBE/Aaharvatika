import { PERMISSIONS, type RenewalView } from "@aaharvatika/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { useAccounts, usePaymentsToday, useRenewals } from "../../features/billing/billing.queries";
import { Amount, Section, StatCard } from "../../features/billing/ui";
import { useClosures } from "../../features/closures/closures.queries";
import { amountText } from "../../features/inventory/InventoryParts";
import { useInventory } from "../../features/inventory/inventory.queries";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { AttentionList, TodayMealsGrid } from "../../features/today/TodayMeals";
import { useMessToday } from "../../features/today/today.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";
import { WEEKDAYS } from "./ClosuresPage";

/**
 * The messwala's daily view: every meal of the mess's today with its menu, status, expected and collected counts and
 * preparation changes, plus what needs attention. All figures come from the server's single Today read.
 */
export function TodayPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MEALS_VIEW)) {
    return (
      <Alert tone="info" title="Today">
        Your role cannot see the daily dashboard.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="Waiting for approval">
        The daily dashboard is available once this mess has been approved.
      </Alert>
    );
  }
  return (
    <Today
      messId={membership.messId}
      money={can(membership.role, PERMISSIONS.BILLING_VIEW)}
      closures={can(membership.role, PERMISSIONS.MENUS_MANAGE)}
      stock={can(membership.role, PERMISSIONS.INVENTORY_MANAGE)}
    />
  );
}

function Today({ messId, money, closures, stock }: { messId: string; money: boolean; closures: boolean; stock: boolean }) {
  const today = useMessToday(messId);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Daily operations" title="Today" description={today.data ? `${formatMenuDate(today.data.date)} · updates every minute` : "What to prepare and serve today."} />
      {today.isPending ? (
        <ListSkeleton label="Loading today…" rows={3} />
      ) : today.isError ? (
        <>
          <Alert tone="error">{describeError(today.error).message}</Alert>
          <Button onClick={() => void today.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          <Section title="Needs attention">
            <AttentionList items={today.data.attention} base={`/m/${messId}`} />
          </Section>
          {!today.data.plansInUse ? (
            <Alert tone="info">Meal plans are not in use yet, so expected counts are zero until students subscribe.</Alert>
          ) : null}
          <TodayMealsGrid data={today.data} />
        </>
      )}
      {money ? <MoneyToday messId={messId} /> : null}
      {money ? <StudentsSummary messId={messId} /> : null}
      {money ? <Renewals messId={messId} /> : null}
      {stock ? <LowStock messId={messId} /> : null}
      {closures ? <UpcomingClosures messId={messId} /> : null}
    </div>
  );
}

/** Shows a section's loading and error states; renders `children` once the data is in. */
function Loaded<T>({ query, label, children }: { query: UseQueryResult<T>; label: string; children: (data: T) => ReactNode }) {
  if (query.isPending) return <ListSkeleton label={label} rows={2} />;
  if (query.isError)
    return (
      <div className="space-y-2">
        <Alert tone="error">{describeError(query.error).message}</Alert>
        <Button size="xs" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  return <>{children(query.data)}</>;
}

const TOP_DUES = 5;

/**
 * Money at a glance, messwala only: today's payments and refunds from the ledger, and outstanding dues from the
 * account balances. Every figure is the server's; this page only picks the largest balances to list.
 */
function MoneyToday({ messId }: { messId: string }) {
  const payments = usePaymentsToday(messId);
  const dues = useAccounts(messId, "due");
  const base = `/m/${messId}/billing`;
  return (
    <Section title="Money" actions={<Link to={`${base}/accounts`} className="text-sm font-semibold text-brand-700 hover:underline">All accounts</Link>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Loaded query={payments} label="Loading today's payments…">
          {(p) => (
            <>
              <StatCard label="Received today" hint={p.payments.count === 1 ? "1 payment" : `${p.payments.count} payments`}>
                <Amount paise={p.payments.amountPaise} />
              </StatCard>
              <StatCard label="Refunded today" hint={p.refunds.count === 1 ? "1 refund" : `${p.refunds.count} refunds`}>
                <Amount paise={p.refunds.amountPaise} />
              </StatCard>
            </>
          )}
        </Loaded>
        <Loaded query={dues} label="Loading dues…">
          {(d) => (
            <StatCard label="Outstanding dues" hint={d.accounts.length === 1 ? "1 student owes" : `${d.accounts.length} students owe`}>
              <Amount paise={d.totals.duePaise} />
            </StatCard>
          )}
        </Loaded>
      </div>
      <div className="mt-4">
        <Loaded query={dues} label="Loading students owing…">
          {(d) =>
            d.accounts.length === 0 ? (
              <EmptyState title="No dues">Every student account is settled or in credit.</EmptyState>
            ) : (
              <>
                <h3 className="mb-2 text-sm font-semibold">Students owing</h3>
                <ul aria-label="Students owing" className="divide-y divide-line rounded-lg border border-line bg-white">
                  {[...d.accounts]
                    .sort((a, b) => b.balancePaise - a.balancePaise)
                    .slice(0, TOP_DUES)
                    .map((a) => (
                      <li key={a.memberId} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                        <Link to={`${base}/accounts/${a.memberId}`} className="font-semibold text-brand-700 hover:underline">
                          {a.studentName}
                        </Link>
                        {a.memberStatus === "INACTIVE" ? <Badge tone="neutral">Inactive</Badge> : null}
                        <Amount paise={a.balancePaise} className="ml-auto" />
                      </li>
                    ))}
                </ul>
                {d.accounts.length > TOP_DUES ? (
                  <Link to={`${base}/accounts`} className="mt-2 inline-block text-sm font-semibold text-brand-700 hover:underline">
                    See all {d.accounts.length} students owing
                  </Link>
                ) : null}
              </>
            )
          }
        </Loaded>
      </div>
    </Section>
  );
}

/**
 * Subscription renewals (S5), messwala only: subscriptions whose last day falls in the mess's next or previous
 * window with no later subscription for the student. The server decides the window, the mess date and "renewed".
 */
/**
 * Students & subscriptions (S3), messwala only: counts on the mess's today from the same read as the renewals section
 * (one request). Join requests do not exist: the messwala adds students.
 */
function StudentsSummary({ messId }: { messId: string }) {
  const list = useRenewals(messId);
  const link = "text-sm font-semibold text-brand-700 hover:underline";
  return (
    <Section title="Students & subscriptions">
      <Loaded query={list} label="Loading students and subscriptions…">
        {({ summary: s, endingSoon, windowDays }) => (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Active students" hint={<Link to={`/m/${messId}/students`} className={link}>View students</Link>}>
                {s.activeStudents}
              </StatCard>
              <StatCard label="Active subscriptions" hint={<Link to={`/m/${messId}/billing/subscriptions`} className={link}>View subscriptions</Link>}>
                {s.activeSubscriptions}
              </StatCard>
              <StatCard label="Without a subscription" hint={<Link to={`/m/${messId}/students?subscription=none`} className={link}>View all</Link>}>
                {s.withoutSubscription}
              </StatCard>
              <StatCard label={`Ending in ${windowDays} days`} hint="Not renewed yet · see Renewals">
                {endingSoon.length}
              </StatCard>
            </div>
            {s.activeStudents === 0 ? (
              <div className="mt-4">
                <EmptyState title="No active students yet">Add students to start subscriptions and meal passes.</EmptyState>
              </div>
            ) : s.withoutSubscription > 0 ? (
              <div className="mt-4">
                <h3 className="mb-2 text-sm font-semibold">Active students without a subscription today</h3>
                <ul aria-label="Students without a subscription" className="divide-y divide-line rounded-lg border border-line bg-white">
                  {s.withoutSubscriptionSample.map((x) => (
                    <li key={x.memberId} className="px-4 py-2.5 text-sm">
                      <Link to={`/m/${messId}/students/${x.memberId}`} className="font-semibold text-brand-700 hover:underline">
                        {x.studentName}
                      </Link>
                    </li>
                  ))}
                </ul>
                {s.withoutSubscription > s.withoutSubscriptionSample.length ? (
                  <Link to={`/m/${messId}/students?subscription=none`} className={`mt-2 inline-block ${link}`}>
                    and {s.withoutSubscription - s.withoutSubscriptionSample.length} more
                  </Link>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </Loaded>
    </Section>
  );
}

function Renewals({ messId }: { messId: string }) {
  const list = useRenewals(messId);
  return (
    <Section title="Renewals" actions={<Link to={`/m/${messId}/billing/accounts`} className="text-sm font-semibold text-brand-700 hover:underline">All accounts</Link>}>
      <Loaded query={list} label="Loading renewals…">
        {(data) =>
          data.endingSoon.length === 0 && data.endedRecently.length === 0 ? (
            <EmptyState title="No renewals due">
              No subscription ends in the next {data.windowDays} days or ended in the last {data.windowDays} days without a renewal.
            </EmptyState>
          ) : (
            <div className="space-y-4">
              <RenewalList messId={messId} title={`Ending in the next ${data.windowDays} days`} rows={data.endingSoon} empty="No subscription ends in this window." />
              <RenewalList messId={messId} title={`Ended in the last ${data.windowDays} days, not renewed`} rows={data.endedRecently} empty="No subscription ended unrenewed in this window." ended />
            </div>
          )
        }
      </Loaded>
    </Section>
  );
}

function renewalDaysText(r: RenewalView, ended: boolean): string {
  if (ended) return r.days === 1 ? "Ended yesterday" : `Ended ${r.days} days ago`;
  if (r.days === 0) return "Last day today";
  return r.days === 1 ? "1 day left" : `${r.days} days left`;
}

function RenewalList({ messId, title, rows, empty, ended = false }: { messId: string; title: string; rows: RenewalView[]; empty: string; ended?: boolean }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-600">{empty}</p>
      ) : (
        <ul aria-label={title} className="divide-y divide-line rounded-lg border border-line bg-white">
          {rows.map((r) => (
            <li key={r.subscriptionId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
              <Link to={`/m/${messId}/billing/accounts/${r.memberId}`} className="font-semibold text-brand-700 hover:underline">
                {r.studentName}
              </Link>
              <span className="text-slate-600">{r.planName}</span>
              <span className="text-slate-600">last day {formatMenuDate(r.endsOn, "short")}</span>
              <Badge tone={ended ? "danger" : r.days <= 2 ? "warning" : "neutral"} className="ml-auto">
                {renewalDaysText(r, ended)}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const UPCOMING_DAYS = 30;

/** YYYY-MM-DD plus `days`, as calendar arithmetic (no time zone involved: the start is already the mess's date). */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Closures, holidays and weekly offs in the mess's next 30 days, from the closures read (the mess's own dates). */
function UpcomingClosures({ messId }: { messId: string }) {
  const list = useClosures(messId);
  return (
    <Section title={`Closures in the next ${UPCOMING_DAYS} days`} actions={<Link to={`/m/${messId}/closures`} className="text-sm font-semibold text-brand-700 hover:underline">Manage closures</Link>}>
      <Loaded query={list} label="Loading closures…">
        {(data) => {
          const until = addDays(data.businessDate, UPCOMING_DAYS);
          const closures = data.closures.filter((c) => c.lifted === null && c.date >= data.businessDate && c.date <= until);
          const weeklyOffs = data.weeklyOffs.filter((w) => (w.effectiveUntil === null || w.effectiveUntil >= data.businessDate) && w.effectiveFrom <= until);
          if (closures.length === 0 && weeklyOffs.length === 0) return <EmptyState title={`No closures in the next ${UPCOMING_DAYS} days`}>Every meal runs as usual.</EmptyState>;
          return (
            <ul aria-label="Upcoming closures" className="divide-y divide-line rounded-lg border border-line bg-white">
              {closures.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="font-semibold">{c.date === data.businessDate ? "Today" : formatMenuDate(c.date, "short")}</span>
                  <span>{c.mealName ?? "Whole day"}</span>
                  <Badge tone={c.kind === "EMERGENCY" ? "warning" : "neutral"}>{c.kind === "EMERGENCY" ? "Emergency" : "Holiday"}</Badge>
                  <span className="text-slate-600">— {c.reason}</span>
                </li>
              ))}
              {weeklyOffs.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="font-semibold">Every {WEEKDAYS[w.weekday - 1]}</span>
                  <span>{w.mealName ?? "Whole day"}</span>
                  <Badge tone="neutral">Weekly off</Badge>
                  <span className="text-slate-600">
                    {w.effectiveFrom > data.businessDate ? `from ${formatMenuDate(w.effectiveFrom, "short")} ` : ""}
                    {w.effectiveUntil !== null ? `until ${formatMenuDate(w.effectiveUntil, "short")} ` : ""}— {w.reason}
                  </span>
                </li>
              ))}
            </ul>
          );
        }}
      </Loaded>
    </Section>
  );
}

/** Inventory alerts (S6): active ingredients at or below their low-stock level, from the inventory list read. */
function LowStock({ messId }: { messId: string }) {
  const list = useInventory(messId, false);
  return (
    <Section title="Low stock" actions={<Link to={`/m/${messId}/inventory`} className="text-sm font-semibold text-brand-700 hover:underline">Open inventory</Link>}>
      <Loaded query={list} label="Loading stock…">
        {(data) => {
          const low = data.items.filter((i) => i.low);
          if (low.length === 0) return <EmptyState title="Nothing is low on stock">Ingredients at or below their low-stock level appear here.</EmptyState>;
          return (
            <ul aria-label="Low stock" className="divide-y divide-line rounded-lg border border-warning-200 bg-white">
              {low.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                  <Link to={`/m/${messId}/inventory/${i.id}`} className="font-semibold text-charcoal hover:text-brand-700 hover:underline">
                    {i.name}
                  </Link>
                  <Badge tone="warning">Low stock</Badge>
                  <span className="ml-auto tabular-nums">
                    <span className="font-semibold">{amountText(i.balance, i.unit)}</span>
                    <span className="text-slate-600"> left · low at {amountText(i.lowStockLevel!, i.unit)}</span>
                  </span>
                </li>
              ))}
            </ul>
          );
        }}
      </Loaded>
    </Section>
  );
}
