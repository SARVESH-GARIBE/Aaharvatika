import { PERMISSIONS, type AttentionItem, type ClosureListResponse, type RenewalView, type TodayMealView, type TodayResponse } from "@aaharvatika/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { AlertIcon, ArrowRightIcon, CalendarIcon, InfoIcon, WarningIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass } from "../../components/ui/styles";
import { useMe } from "../../features/auth/auth.hooks";
import { can } from "../../features/auth/permissions";
import { useAccounts, usePaymentsToday, useRenewals } from "../../features/billing/billing.queries";
import { formatPaise } from "../../features/billing/money";
import { useClosures } from "../../features/closures/closures.queries";
import { amountText } from "../../features/inventory/InventoryParts";
import { useInventory } from "../../features/inventory/inventory.queries";
import { formatMenuDate, formatTimeIn } from "../../features/menu-days/day-state";
import { useMessToday } from "../../features/today/today.queries";
import { describeError } from "../../lib/errors";
import { IMAGES, mealPhoto } from "../../lib/images";
import { useMess } from "../../routes/mess-context";
import { WEEKDAYS } from "./ClosuresPage";

/**
 * The messwala's daily view: a greeting, the meal being served (or next), money, each meal's progress, what needs
 * attention, students and what is coming up. All figures come from the server's reads.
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
      <Alert tone="warning" title="This mess is not active">
        The daily dashboard is available once this mess is active.
      </Alert>
    );
  }
  return (
    <Today
      messId={membership.messId}
      money={can(membership.role, PERMISSIONS.BILLING_VIEW)}
      menus={can(membership.role, PERMISSIONS.MENUS_MANAGE)}
      stock={can(membership.role, PERMISSIONS.INVENTORY_MANAGE)}
      canImport={can(membership.role, PERMISSIONS.STUDENTS_MANAGE)}
    />
  );
}

/** Cards of the dashboard: white, softly rounded, warm hairline. */
const CARD = "rounded-[1.75rem] border border-[#efe6da] bg-white";
const H2 = "font-display text-[1.375rem] font-semibold tracking-tight";

function Today({ messId, money, menus, stock, canImport }: { messId: string; money: boolean; menus: boolean; stock: boolean; canImport: boolean }) {
  const today = useMessToday(messId);
  const me = useMe();
  const base = `/m/${messId}`;
  const firstName = me.data?.user.name.trim().split(/\s+/)[0] ?? "";
  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-brand-700">{today.data ? formatMenuDate(today.data.date) : "\u00a0"}</p>
          <h1 className="mt-1 font-display text-[2.125rem] leading-tight font-semibold tracking-tight sm:text-[2.375rem]">
            {today.data ? `${greeting(today.data.now, today.data.timeZone)}${firstName ? `, ${firstName}` : ""}` : "Today"}
          </h1>
        </div>
        {canImport ? (
          <Link to={`${base}/students/import`} className={`${buttonClass("primary")} min-h-11 gap-2 px-5`}>
            Import Students
          </Link>
        ) : null}
      </div>

      {today.isPending ? (
        <ListSkeleton label="Loading today…" rows={3} />
      ) : today.isError ? (
        <>
          <Alert tone="error">{describeError(today.error).message}</Alert>
          <Button onClick={() => void today.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-3">
            <FeaturedMeal data={today.data} base={base} menus={menus} wide={!money} />
            {money ? <MoneyCard messId={messId} /> : null}
          </div>

          <section aria-labelledby="meals-heading" className="space-y-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="meals-heading" className={H2}>
                Today's meals
              </h2>
              {menus ? (
                <Link to={`${base}/menus`} className="text-sm font-semibold text-brand-700 hover:underline">
                  Open menu calendar →
                </Link>
              ) : null}
            </div>
            {!today.data.plansInUse ? <p className="text-xs text-stone-600">Meal subscriptions are not configured yet.</p> : null}
            <ul aria-label="Today's meals" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {today.data.meals.map((m) => (
                <MealRow key={m.mealTypeId} meal={m} timeZone={today.data.timeZone} />
              ))}
            </ul>
          </section>

          <div className="grid gap-5 lg:grid-cols-3">
            <NeedsAttention items={today.data.attention} base={base} />
            {money ? <StudentsCard messId={messId} /> : null}
            {money || stock || menus ? <ComingUp messId={messId} money={money} stock={stock} closures={menus} /> : null}
          </div>
        </>
      )}
    </div>
  );
}

/** "Good morning" etc. at the mess's own time of day. */
function greeting(now: string, timeZone: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(new Date(now)));
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

const serviceTime = (meal: TodayMealView, timeZone: string) =>
  meal.service ? `${formatTimeIn(meal.service.startsAt, timeZone)}–${formatTimeIn(meal.service.endsAt, timeZone)}` : null;

const percent = (meal: TodayMealView) => {
  const c = meal.counts;
  return c.expectedTotal > 0 ? Math.min(100, Math.round((c.collected / c.expectedTotal) * 100)) : 0;
};

const collectedText = (meal: TodayMealView) => `${meal.counts.collected}${meal.counts.expectedTotal > 0 ? ` / ${meal.counts.expectedTotal}` : ""} collected`;

/** The meal being served now; else the next one today; else the last one. Closed meals are skipped. */
function featured(meals: TodayMealView[]): { meal: TodayMealView; label: string } | null {
  const open = meals.filter((m) => !m.closed && m.service);
  const serving = open.find((m) => m.service!.phase === "IN_SERVICE");
  if (serving) return { meal: serving, label: "Serving now" };
  const next = open.filter((m) => m.service!.phase !== "ENDED").sort((a, b) => a.service!.startsAt.localeCompare(b.service!.startsAt))[0];
  if (next) return { meal: next, label: "Up next" };
  const last = open.at(-1);
  return last ? { meal: last, label: "Last meal today" } : null;
}

function FeaturedMeal({ data, base, menus, wide }: { data: TodayResponse; base: string; menus: boolean; wide: boolean }) {
  const pick = featured(data.meals);
  if (!pick) {
    return (
      <section className={`${CARD} flex items-center p-7 ${wide ? "lg:col-span-3" : "lg:col-span-2"}`}>
        <p className="text-stone-600">No meals are served today.</p>
      </section>
    );
  }
  const { meal, label } = pick;
  const photo = mealPhoto(meal.name);
  const time = serviceTime(meal, data.timeZone);
  const live = label === "Serving now";
  return (
    <section aria-labelledby="featured-meal" className={`${CARD} flex flex-col overflow-hidden sm:flex-row ${wide ? "lg:col-span-3" : "lg:col-span-2"}`}>
      {photo ? (
        <img src={photo} alt="" className="h-48 w-full object-cover sm:h-auto sm:w-[42%] sm:max-w-sm" />
      ) : (
        <div aria-hidden="true" className="hidden bg-brand-50 sm:block sm:w-[30%]" />
      )}
      <div className="flex flex-1 flex-col gap-3.5 p-6 sm:p-7">
        <span className="inline-flex items-center gap-2 self-start rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700">
          <span aria-hidden="true" className={`size-2 rounded-full bg-brand-600 ${live ? "ring-4 ring-brand-100" : ""}`} />
          {label}
          {time ? ` · ${time}` : ""}
        </span>
        <h2 id="featured-meal" className="font-display text-[2.125rem] leading-none font-semibold tracking-tight">
          {meal.name}
        </h2>
        <p className="-mt-1 text-sm text-stone-600">{meal.menu ? meal.menu.items.map((i) => i.name).join(" · ") || "Menu published" : "No menu published yet."}</p>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="font-display text-5xl font-semibold tabular-nums">{meal.counts.collected}</span>
          <span className="text-[0.9375rem] text-stone-600">{meal.counts.expectedTotal > 0 ? `of ${meal.counts.expectedTotal} collected` : "collected"}</span>
          {meal.counts.remaining > 0 ? <span className="ml-auto text-sm font-semibold text-brand-700">{meal.counts.remaining} to go</span> : null}
        </div>
        <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-[#f3ece2]">
          <div className="h-full rounded-full bg-brand-600" style={{ width: `${percent(meal)}%` }} />
        </div>
        <div className="mt-1.5 flex flex-wrap gap-2.5">
          <Link to={`${base}/collections`} className={`${buttonClass("primary")} min-h-11 bg-charcoal px-5 hover:bg-charcoal-soft active:bg-charcoal`}>
            View collections
          </Link>
          {menus ? (
            <Link to={`${base}/menus/days/${data.date}`} className={`${buttonClass("secondary")} min-h-11 border-[#e0d6c8] bg-transparent px-5`}>
              Open today's menu
            </Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** One meal of the day: photo, status, collected against expected, service time. */
function MealRow({ meal, timeZone }: { meal: TodayMealView; timeZone: string }) {
  const photo = mealPhoto(meal.name);
  const phase = meal.service?.phase;
  const status = meal.closed
    ? { text: "Closed", tone: "danger" as const }
    : phase === "IN_SERVICE"
      ? { text: "Serving now", tone: "brand" as const }
      : phase === "ENDED"
        ? { text: "Done", tone: "success" as const }
        : meal.menu
          ? { text: "Menu published", tone: "neutral" as const }
          : { text: "Not published", tone: "warning" as const };
  const time = serviceTime(meal, timeZone);
  return (
    <li aria-label={meal.name} className={`${CARD} flex items-center gap-4 rounded-3xl p-4 ${status.tone === "brand" ? "border-2 border-brand-600" : ""}`}>
      {photo ? (
        <img src={photo} alt="" className="size-[4.5rem] shrink-0 rounded-full object-cover ring-4 ring-cream" />
      ) : (
        <span aria-hidden="true" className="grid size-[4.5rem] shrink-0 place-items-center rounded-full bg-brand-50 text-brand-600 ring-4 ring-cream">
          <CalendarIcon className="size-6" />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate text-base font-bold">{meal.name}</h3>
          {status.tone === "brand" ? (
            <span className="shrink-0 rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-semibold text-white">{status.text}</span>
          ) : (
            <Badge tone={status.tone}>{status.text}</Badge>
          )}
        </div>
        <p className="text-[0.8125rem] text-stone-600">
          <span className="font-semibold text-charcoal tabular-nums">{collectedText(meal)}</span>
          {time ? ` · ${time}` : ""}
        </p>
        <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-[#f3ece2]">
          <div className={`h-full rounded-full ${status.tone === "success" ? "bg-success-600" : "bg-brand-600"}`} style={{ width: `${percent(meal)}%` }} />
        </div>
      </div>
    </li>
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

/** Messwala only: money received today and outstanding dues, on the leaf-green card. */
function MoneyCard({ messId }: { messId: string }) {
  const payments = usePaymentsToday(messId);
  const dues = useAccounts(messId, "due");
  return (
    <section aria-label="Money" className="relative flex flex-col gap-5 overflow-hidden rounded-[1.75rem] bg-leaf p-6 text-white sm:p-7">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="absolute -top-8 -right-9 size-36 rotate-[30deg] opacity-15">
        <path d="M12 2C6 6 5 14 12 22c7-8 6-16 0-20z" fill="#fff" />
      </svg>
      <Loaded query={payments} label="Loading today's payments…">
        {(p) => (
          <div>
            <h2 className="text-sm font-semibold text-white/80">Money received</h2>
            <p className="mt-1 font-display text-[2.75rem] leading-none font-semibold tabular-nums">{formatPaise(p.payments.amountPaise)}</p>
            <p className="mt-2 text-sm text-white/85">{`${plural(p.payments.count, "payment", "payments")} today${p.refunds.count > 0 ? ` · ${formatPaise(p.refunds.amountPaise)} refunded` : ""}`}</p>
          </div>
        )}
      </Loaded>
      <div className="h-px bg-white/20" />
      <Loaded query={dues} label="Loading dues…">
        {(d) => (
          <div>
            <p className="text-sm font-semibold text-white/80">Outstanding dues</p>
            <p className="mt-1 font-display text-3xl font-semibold tabular-nums">{formatPaise(d.totals.duePaise)}</p>
            {d.accounts.length > 0 ? (
              <Link to={`/m/${messId}/billing/accounts`} className="mt-1 inline-block text-sm font-semibold text-white underline-offset-4 hover:underline">
                {plural(d.accounts.length, "student owes", "students owe")}
              </Link>
            ) : null}
          </div>
        )}
      </Loaded>
      <Link to={`/m/${messId}/billing/accounts`} className="mt-auto grid min-h-11 place-items-center rounded-full bg-cream text-sm font-bold text-leaf-dark transition-colors hover:bg-white">
        View student accounts
      </Link>
    </section>
  );
}

const SEVERITY_ICON: Record<AttentionItem["severity"], { icon: typeof AlertIcon; className: string }> = {
  danger: { icon: AlertIcon, className: "bg-red-50 text-red-700" },
  warning: { icon: WarningIcon, className: "bg-warning-50 text-warning-700" },
  info: { icon: InfoIcon, className: "bg-[#f3ece2] text-stone-600" },
};

/** Live conditions from the database, one row each, with a button to where it is resolved. */
function NeedsAttention({ items, base }: { items: AttentionItem[]; base: string }) {
  return (
    <section aria-labelledby="attention-heading" className={`${CARD} p-6`}>
      <div className="mb-2 flex items-center gap-2.5">
        <h2 id="attention-heading" className={H2}>
          Needs attention
        </h2>
        {items.length === 0 ? <Badge tone="success">All clear</Badge> : <Badge tone="warning">{items.length}</Badge>}
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-stone-600">Nothing is waiting for you right now.</p>
      ) : (
        <ul aria-label="Needs attention">
          {items.map((a, n) => {
            const s = SEVERITY_ICON[a.severity];
            return (
              <li key={`${a.code}-${n}`} className="flex items-center gap-3 border-t border-[#f3ece2] py-3">
                <span aria-hidden="true" className={`grid size-9.5 shrink-0 place-items-center rounded-[0.8rem] ${s.className}`}>
                  <s.icon className="size-[1.1rem]" />
                </span>
                <span className="min-w-0 flex-1 text-sm leading-snug">
                  <span className="block font-semibold">{a.title}</span>
                  <span className="block truncate text-stone-600" title={a.detail}>
                    {a.detail}
                  </span>
                </span>
                {a.path ? (
                  <Link to={`${base}/${a.path}`} className={`${buttonClass("secondary", "sm")} border-[#e0d6c8]`}>
                    Open
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Messwala only: active students and subscriptions (the renewals read). */
function StudentsCard({ messId }: { messId: string }) {
  const people = useRenewals(messId);
  const base = `/m/${messId}`;
  const tile = "rounded-[1.125rem] bg-cream px-4 py-3.5";
  return (
    <section aria-labelledby="students-heading" className={`${CARD} flex flex-col gap-4 p-6`}>
      <h2 id="students-heading" className={H2}>
        Students
      </h2>
      <Loaded query={people} label="Loading students…">
        {({ summary: s }) => (
          <div className="grid grid-cols-2 gap-3">
            <div className={tile}>
              <p className="text-[0.8125rem] text-stone-600">Active students</p>
              <span className="font-display text-[2rem] leading-tight font-semibold tabular-nums">{s.activeStudents}</span>
            </div>
            <div className={tile}>
              <p className="text-[0.8125rem] text-stone-600">Active subscriptions</p>
              <span className="font-display text-[2rem] leading-tight font-semibold tabular-nums">{s.activeSubscriptions}</span>
              {s.withoutSubscription > 0 ? (
                <Link to={`${base}/students?subscription=none`} className="block text-xs font-semibold text-brand-700 hover:underline">
                  {`${s.withoutSubscription} without one`}
                </Link>
              ) : null}
            </div>
          </div>
        )}
      </Loaded>
      <Link to={`${base}/students`} className={`${buttonClass("secondary")} mt-auto min-h-11 border-[#e0d6c8] bg-transparent`}>
        View students
        <ArrowRightIcon className="size-4" />
      </Link>
    </section>
  );
}

/** Renewals, low stock and closures in the next 30 days; hidden when none of them has anything to show. */
function ComingUp({ messId, money, stock, closures }: { messId: string; money: boolean; stock: boolean; closures: boolean }) {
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
  const row = "flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[#f3ece2] py-2.5 text-sm";
  return (
    <section aria-labelledby="coming-heading" className={`${CARD} p-6`}>
      <h2 id="coming-heading" className={H2}>
        Coming up
      </h2>
      <p className="mt-0.5 mb-2 text-sm text-stone-600">{counts.join(" · ")}</p>
      {r.length > 0 ? (
        <ul aria-label="Renewals">
          {r.map(({ x, ended }) => (
            <li key={x.subscriptionId} className={row}>
              <Link to={`/m/${messId}/billing/accounts/${x.memberId}`} className="font-semibold text-brand-700 hover:underline">
                {x.studentName}
              </Link>
              <span className="text-stone-600">{x.planName}</span>
              <Badge tone={ended ? "danger" : x.days <= 2 ? "warning" : "neutral"} className="ml-auto">
                {renewalDaysText(x, ended)}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {low.length > 0 ? (
        <ul aria-label="Low stock">
          {low.map((i) => (
            <li key={i.id} className={row}>
              <Link to={`/m/${messId}/inventory/${i.id}`} className="font-semibold text-charcoal hover:text-brand-700 hover:underline">
                {i.name}
              </Link>
              <Badge tone="warning">Low stock</Badge>
              <span className="ml-auto text-stone-600 tabular-nums">{amountText(i.balance, i.unit)} left</span>
            </li>
          ))}
        </ul>
      ) : null}
      {upcoming.closures.length + upcoming.weeklyOffs.length > 0 ? (
        <ul aria-label="Upcoming closures">
          {upcoming.closures.map((c) => (
            <li key={c.id} className={row}>
              <span className="font-semibold">{c.date === closureList.data!.businessDate ? "Today" : formatMenuDate(c.date, "short")}</span>
              <span>{c.mealName ?? "Whole day"}</span>
              <Badge tone={c.kind === "EMERGENCY" ? "warning" : "neutral"}>{c.kind === "EMERGENCY" ? "Emergency" : "Holiday"}</Badge>
              <span className="truncate text-stone-600">{c.reason}</span>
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
    </section>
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
