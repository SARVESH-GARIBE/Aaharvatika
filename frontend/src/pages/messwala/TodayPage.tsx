import { PERMISSIONS, type ClosureListResponse, type RenewalView } from "@aaharvatika/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { useAccounts, usePaymentsToday, useRenewals } from "../../features/billing/billing.queries";
import { cardClass } from "../../components/ui/styles";
import { Amount, StatCard } from "../../features/billing/ui";
import { useClosures } from "../../features/closures/closures.queries";
import { formatPaise } from "../../features/billing/money";
import { amountText } from "../../features/inventory/InventoryParts";
import { useInventory } from "../../features/inventory/inventory.queries";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { AttentionList, TodayMealSummary } from "../../features/today/TodayMeals";
import { useMessToday } from "../../features/today/today.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";
import { WEEKDAYS } from "./ClosuresPage";

/**
 * The messwala's daily view, kept to one screen: what needs attention, each meal's collected count and menu status,
 * money and student figures, and the less urgent updates folded away. All figures come from the server's reads.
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
    <div className="space-y-4">
      <PageHeader title="Today" description={today.data ? formatMenuDate(today.data.date) : null} />
      {today.isPending ? (
        <ListSkeleton label="Loading today…" rows={3} />
      ) : today.isError ? (
        <>
          <Alert tone="error">{describeError(today.error).message}</Alert>
          <Button onClick={() => void today.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          <section aria-labelledby="attention-heading" className={`${cardClass} px-4 py-3`}>
            <div className="flex items-center gap-2">
              <h2 id="attention-heading" className="text-sm font-semibold">
                Needs attention
              </h2>
              {today.data.attention.length === 0 ? <Badge tone="success">All clear</Badge> : <Badge tone="warning">{today.data.attention.length}</Badge>}
            </div>
            <AttentionList items={today.data.attention} base={`/m/${messId}`} />
          </section>
          {!today.data.plansInUse ? <p className="text-xs text-slate-600">Meal subscriptions are not configured yet.</p> : null}
          <ul aria-label="Today's meals" className="grid gap-3 sm:grid-cols-3">
            {today.data.meals.map((m) => (
              <TodayMealSummary key={m.mealTypeId} meal={m} />
            ))}
          </ul>
        </>
      )}
      {money ? <Figures messId={messId} /> : null}
      {money || stock || closures ? <OtherUpdates messId={messId} money={money} stock={stock} closures={closures} /> : null}
    </div>
  );
}

/** Shows a section's loading and error states; renders `children` once the data is in. */
function Loaded<T>({ query, label, children }: { query: UseQueryResult<T>; label: string; children: (data: T) => ReactNode }) {
  if (query.isPending) return <ListSkeleton label={label} rows={1} />;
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

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * Messwala only: money received today and outstanding dues (ledger and account balances), active students and
 * subscriptions (the renewals read). Every figure is the server's.
 */
function Figures({ messId }: { messId: string }) {
  const payments = usePaymentsToday(messId);
  const dues = useAccounts(messId, "due");
  const people = useRenewals(messId);
  const base = `/m/${messId}`;
  const link = "font-semibold text-brand-700 hover:underline";
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Loaded query={payments} label="Loading today's payments…">
        {(p) => (
          <StatCard label="Money received" hint={`${plural(p.payments.count, "payment", "payments")} today${p.refunds.count > 0 ? ` · ${formatPaise(p.refunds.amountPaise)} refunded` : ""}`}>
            <Amount paise={p.payments.amountPaise} />
          </StatCard>
        )}
      </Loaded>
      <Loaded query={dues} label="Loading dues…">
        {(d) => (
          <StatCard label="Outstanding dues" hint={d.accounts.length > 0 ? <Link to={`${base}/billing/accounts`} className={link}>{`${plural(d.accounts.length, "student owes", "students owe")}`}</Link> : null}>
            <Amount paise={d.totals.duePaise} />
          </StatCard>
        )}
      </Loaded>
      <Loaded query={people} label="Loading students…">
        {({ summary: s }) => (
          <>
            <StatCard label="Active students" hint={<Link to={`${base}/students`} className={link}>View students</Link>}>
              {s.activeStudents}
            </StatCard>
            <StatCard label="Active subscriptions" hint={s.withoutSubscription > 0 ? <Link to={`${base}/students?subscription=none`} className={link}>{`${s.withoutSubscription} without one`}</Link> : null}>
              {s.activeSubscriptions}
            </StatCard>
          </>
        )}
      </Loaded>
    </div>
  );
}

/** Renewals, low stock and closures in one collapsed section; hidden when none of them has anything to show. */
function OtherUpdates({ messId, money, stock, closures }: { messId: string; money: boolean; stock: boolean; closures: boolean }) {
  const renewals = useRenewals(messId, money);
  const inventory = useInventory(messId, false, stock);
  const closureList = useClosures(messId, closures);
  const r = money && renewals.data ? [...renewals.data.endingSoon.map((x) => ({ x, ended: false })), ...renewals.data.endedRecently.map((x) => ({ x, ended: true }))] : [];
  const low = stock && inventory.data ? inventory.data.items.filter((i) => i.low) : [];
  const upcoming = closures && closureList.data ? upcomingClosures(closureList.data) : { closures: [], weeklyOffs: [] };
  const counts = [
    r.length > 0 ? plural(r.length, "renewal", "renewals") : null,
    low.length > 0 ? `${low.length} low stock` : null,
    upcoming.closures.length + upcoming.weeklyOffs.length > 0 ? plural(upcoming.closures.length + upcoming.weeklyOffs.length, "closure", "closures") : null,
  ].filter(Boolean);
  if (counts.length === 0) return null;
  const row = "flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm";
  return (
    <details className={`${cardClass} group px-4 py-3`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold">
        Other updates <span className="font-normal text-slate-600">{counts.join(" · ")}</span>
        <span aria-hidden="true" className="ml-auto text-slate-500 transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="mt-2 space-y-3">
        {r.length > 0 ? (
          <ul aria-label="Renewals" className="divide-y divide-line">
            {r.map(({ x, ended }) => (
              <li key={x.subscriptionId} className={row}>
                <Link to={`/m/${messId}/billing/accounts/${x.memberId}`} className="font-semibold text-brand-700 hover:underline">
                  {x.studentName}
                </Link>
                <span className="text-slate-600">{x.planName}</span>
                <Badge tone={ended ? "danger" : x.days <= 2 ? "warning" : "neutral"} className="ml-auto">
                  {renewalDaysText(x, ended)}
                </Badge>
              </li>
            ))}
          </ul>
        ) : null}
        {low.length > 0 ? (
          <ul aria-label="Low stock" className="divide-y divide-line">
            {low.map((i) => (
              <li key={i.id} className={row}>
                <Link to={`/m/${messId}/inventory/${i.id}`} className="font-semibold text-charcoal hover:text-brand-700 hover:underline">
                  {i.name}
                </Link>
                <Badge tone="warning">Low stock</Badge>
                <span className="ml-auto tabular-nums text-slate-600">{amountText(i.balance, i.unit)} left</span>
              </li>
            ))}
          </ul>
        ) : null}
        {upcoming.closures.length + upcoming.weeklyOffs.length > 0 ? (
          <ul aria-label="Upcoming closures" className="divide-y divide-line">
            {upcoming.closures.map((c) => (
              <li key={c.id} className={row}>
                <span className="font-semibold">{c.date === closureList.data!.businessDate ? "Today" : formatMenuDate(c.date, "short")}</span>
                <span>{c.mealName ?? "Whole day"}</span>
                <Badge tone={c.kind === "EMERGENCY" ? "warning" : "neutral"}>{c.kind === "EMERGENCY" ? "Emergency" : "Holiday"}</Badge>
                <span className="truncate text-slate-600">{c.reason}</span>
              </li>
            ))}
            {upcoming.weeklyOffs.map((w) => (
              <li key={w.id} className={row}>
                <span className="font-semibold">Every {WEEKDAYS[w.weekday - 1]}</span>
                <span>{w.mealName ?? "Whole day"}</span>
                <Badge tone="neutral">Weekly off</Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}

function renewalDaysText(r: RenewalView, ended: boolean): string {
  if (ended) return r.days === 1 ? "Ended yesterday" : `Ended ${r.days} days ago`;
  if (r.days === 0) return "Last day today";
  return r.days === 1 ? "1 day left" : `${r.days} days left`;
}

const UPCOMING_DAYS = 30;

/** YYYY-MM-DD plus `days`, as calendar arithmetic (no time zone involved: the start is already the mess's date). */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Closures, holidays and weekly offs in the mess's next 30 days, from the closures read (the mess's own dates). */
function upcomingClosures(data: ClosureListResponse) {
  const until = addDays(data.businessDate, UPCOMING_DAYS);
  return {
    closures: data.closures.filter((c) => c.lifted === null && c.date >= data.businessDate && c.date <= until),
    weeklyOffs: data.weeklyOffs.filter((w) => (w.effectiveUntil === null || w.effectiveUntil >= data.businessDate) && w.effectiveFrom <= until),
  };
}
