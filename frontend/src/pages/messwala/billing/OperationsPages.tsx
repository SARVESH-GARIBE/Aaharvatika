import type { MealAdjustmentKind, MealAdjustmentView, SubscriptionView } from "@aaharvatika/shared";
import { useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button } from "../../../components/ui/Button";
import { DateInput } from "../../../components/ui/DateInput";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { useToast } from "../../../components/ui/Toast";
import { ArrowDownIcon, CalendarIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, CloseIcon, LayersIcon, PlusIcon, UserOffIcon, UsersIcon } from "../../../components/ui/icons";
import { CHANNEL_LABEL, CancelAdjustmentDialog, RecordAdjustmentDialog } from "../../../features/billing/AdjustmentDialogs";
import { useAccounts, useItems, useMealAdjustments, usePlans, useRenewals, useSubscriptions } from "../../../features/billing/billing.queries";
import { Avatar, BillingHeader, FilterTile, Pill, Segmented, TILE_TONES, TileRow, groupHeader, listShell, type PillTone, type TileTone } from "../../../features/billing/look";
import { formatPaise } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { AssignPlanDialog } from "../../../features/billing/SubscriptionDialogs";
import { ADJUSTMENT_LABEL, ADJUSTMENT_RULE, BillingGate, Failed, formatDay, formatMonth } from "../../../features/billing/ui";
import { useAllMealTypes } from "../../../features/publishing/publishing.queries";

// ── Subscriptions ──────────────────────────────────────────────────────────────────────────────────────

export function SubscriptionsPage() {
  return <BillingGate>{({ messId, mayManage }) => <Subscriptions messId={messId} mayManage={mayManage} />}</BillingGate>;
}

const VIEWS = ["all", "active", "upcoming", "ending", "noplan"] as const;
type View = (typeof VIEWS)[number];

const SUB_PILL: Record<SubscriptionView["status"], { tone: PillTone; label: string }> = {
  ACTIVE: { tone: "leaf", label: "Active" },
  UPCOMING: { tone: "amber", label: "Upcoming" },
  ENDED: { tone: "stone", label: "Ended" },
  CANCELLED: { tone: "stone", label: "Cancelled" },
};

/** The subscription a student's row is about: the one running today, else the next, else the latest. */
const mainOf = (subs: SubscriptionView[]) => subs.find((s) => s.status === "ACTIVE") ?? subs.find((s) => s.status === "UPCOMING") ?? [...subs].sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];

function Subscriptions({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") === "all" ? "all" : "current";
  const askedView = params.get("view");
  const view: View = VIEWS.some((v) => v === askedView) ? (askedView as View) : "all";
  const subs = useSubscriptions(messId, null, status);
  const renewals = useRenewals(messId);
  const plans = usePlans(messId, "exclude");
  const [plan, setPlan] = useState("any");
  const [assigning, setAssigning] = useState<{ memberId: string; studentName: string } | null>(null);
  const toast = useToast();
  const set = (patch: { status?: "all" | "current"; view?: View }) => {
    const p = new URLSearchParams(params);
    const nextStatus = patch.status ?? status;
    const nextView = patch.view ?? view;
    if (nextStatus === "all") p.set("status", "all");
    else p.delete("status");
    if (nextView === "all") p.delete("view");
    else p.set("view", nextView);
    setParams(p);
  };
  const pickView = (v: View) => set({ view: view === v ? "all" : v });

  const endingSoon = useMemo(() => new Map((renewals.data?.endingSoon ?? []).map((r) => [r.subscriptionId, r.days])), [renewals.data]);
  const groups = useMemo(() => groupByStudent(subs.data?.subscriptions ?? []), [subs.data]);
  const planNames = useMemo(() => [...new Set((subs.data?.subscriptions ?? []).map((s) => s.plan.planName))].sort(), [subs.data]);
  const upcoming = groups.filter(([, list]) => list.some((s) => s.status === "UPCOMING")).length;
  const shown = groups.filter(([, list]) => {
    const main = mainOf(list);
    if (!main) return false;
    if (plan !== "any" && !list.some((s) => s.plan.planName === plan)) return false;
    if (view === "active") return main.status === "ACTIVE";
    if (view === "upcoming") return list.some((s) => s.status === "UPCOMING");
    if (view === "ending") return list.some((s) => endingSoon.has(s.id));
    return true;
  });
  const businessDate = renewals.data?.businessDate ?? subs.data?.businessDate ?? null;

  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader title="Subscriptions" description="Which plan each student is on, from when, and what changes next." />
      <TileRow label="Filter subscriptions">
        <FilterTile label="Active today" value={renewals.data?.summary.activeSubscriptions} hint={renewals.data ? `of ${renewals.data.summary.activeStudents} active students` : "Plans running today"} icon={CheckIcon} tone="leaf" picked={view === "active"} onPick={() => pickView("active")} />
        <FilterTile label="Starting soon" value={subs.data ? upcoming : undefined} hint="Upcoming plans" icon={CalendarIcon} tone="amber" picked={view === "upcoming"} onPick={() => pickView("upcoming")} />
        <FilterTile label={`Ending in ${renewals.data?.windowDays ?? 7} days`} value={renewals.data?.endingSoon.length} hint="Not renewed yet" icon={ClockIcon} tone="brand" picked={view === "ending"} onPick={() => pickView("ending")} />
        <FilterTile label="No plan today" value={renewals.data?.summary.withoutSubscription} hint="Active students" icon={UserOffIcon} tone="stone" picked={view === "noplan"} onPick={() => pickView("noplan")} />
      </TileRow>

      {view === "noplan" ? (
        <NoPlan messId={messId} mayManage={mayManage} businessDate={businessDate} renewals={renewals} onAssign={setAssigning} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {planNames.length > 1 ? (
              <Segmented label="Plan" size="sm" options={[{ value: "any", label: "All plans" }, ...planNames.map((n) => ({ value: n, label: n }))]} value={planNames.includes(plan) ? plan : "any"} onChange={setPlan} />
            ) : null}
            <span className="ml-auto">
              <Segmented
                label="Show subscriptions"
                options={[
                  { value: "current", label: "Current & upcoming" },
                  { value: "all", label: "All history" },
                ]}
                value={status}
                onChange={(v) => set({ status: v })}
              />
            </span>
          </div>
          {subs.isPending ? (
            <ListSkeleton label="Loading subscriptions…" rows={4} />
          ) : subs.isError ? (
            <Failed title="Could not load subscriptions" error={subs.error} retry={() => void subs.refetch()} />
          ) : shown.length === 0 ? (
            <EmptyState title={groups.length === 0 ? "No subscriptions" : "No subscription matches"} />
          ) : (
            <ul aria-label="Subscriptions" className={listShell}>
              {shown.map(([memberId, list]) => (
                <SubscriptionRow key={memberId} messId={messId} subs={list} endingSoon={endingSoon} />
              ))}
            </ul>
          )}
        </>
      )}

      {assigning && businessDate && plans.data ? (
        <AssignPlanDialog
          messId={messId}
          memberId={assigning.memberId}
          studentName={assigning.studentName}
          plans={plans.data.plans}
          businessDate={businessDate}
          onClose={() => setAssigning(null)}
          onDone={(m) => {
            setAssigning(null);
            toast.show("success", m);
          }}
        />
      ) : null}
    </div>
  );
}

function SubscriptionRow({ messId, subs, endingSoon }: { messId: string; subs: SubscriptionView[]; endingSoon: Map<string, number> }) {
  const main = mainOf(subs);
  if (!main) return null;
  const others = subs.filter((s) => s.id !== main.id).sort((a, b) => b.startsOn.localeCompare(a.startsOn));
  const left = endingSoon.get(main.id);
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3.5 text-sm sm:px-5">
      <Avatar id={main.memberId} name={main.studentName} />
      <div className="min-w-[9rem] flex-1">
        <Link to={billingPaths.account(messId, main.memberId)} className="block truncate font-semibold text-charcoal hover:text-brand-700">
          {main.studentName}
        </Link>
        <p className="text-xs text-[#6b6158]">
          {formatDay(main.startsOn, "short")} → {main.endsOn ? formatDay(main.endsOn, "short") : "ongoing"}
          {main.replacesSubscriptionId ? " · plan change" : ""}
        </p>
        {others.map((s) => (
          <p key={s.id} className="text-xs text-[#9a8f84]">
            {s.startsOn > main.startsOn ? "Next" : "Before"}: {s.plan.planName} · {formatDay(s.startsOn, "short")} → {s.endsOn ? formatDay(s.endsOn, "short") : "ongoing"} · {SUB_PILL[s.status].label}
          </p>
        ))}
        {main.itemChanges.length > 0 ? (
          <p className="mt-1.5 flex flex-wrap gap-1.5">
            {main.itemChanges.map((c) => (
              <span key={c.id} className="rounded-full bg-cream px-2 py-0.5 text-[0.6875rem] font-medium text-[#5b524a]">
                {c.quantityDelta > 0 ? `+${c.quantityDelta}` : c.quantityDelta === 0 ? "Back to normal:" : c.quantityDelta} {c.itemName} at {c.mealName} from {formatDay(c.effectiveFrom, "short")}
              </span>
            ))}
          </p>
        ) : null}
      </div>
      <Pill tone="stone">
        {main.plan.planName} · {formatPaise(main.plan.pricePaise)}/mo
      </Pill>
      {left !== undefined && main.status === "ACTIVE" ? (
        <Pill tone="due">{left === 0 ? "Last day today" : `${left} ${left === 1 ? "day" : "days"} left`}</Pill>
      ) : (
        <Pill tone={SUB_PILL[main.status].tone}>{SUB_PILL[main.status].label}</Pill>
      )}
      <Link to={billingPaths.account(messId, main.memberId)} aria-label={`Open ${main.studentName}'s account`} className="grid size-8 place-items-center rounded-full text-[#9a8f84] hover:bg-cream hover:text-brand-700">
        <ChevronRightIcon className="size-4" />
      </Link>
    </li>
  );
}

function NoPlan({ messId, mayManage, businessDate, renewals, onAssign }: { messId: string; mayManage: boolean; businessDate: string | null; renewals: ReturnType<typeof useRenewals>; onAssign: (s: { memberId: string; studentName: string }) => void }) {
  if (renewals.isPending) return <ListSkeleton label="Loading students without a plan…" rows={3} />;
  if (renewals.isError) return <Failed title="Could not load students without a plan" error={renewals.error} retry={() => void renewals.refetch()} />;
  const { withoutSubscription, withoutSubscriptionSample } = renewals.data.summary;
  if (withoutSubscription === 0) return <EmptyState title="Every active student has a plan today" />;
  return (
    <>
      <ul aria-label="Students without a plan" className={listShell}>
        {withoutSubscriptionSample.map((s) => (
          <li key={s.memberId} className="flex flex-wrap items-center gap-3 px-5 py-3.5 text-sm">
            <Avatar id={s.memberId} name={s.studentName} />
            <div className="min-w-0 flex-1">
              <Link to={billingPaths.account(messId, s.memberId)} className="block truncate font-semibold text-charcoal hover:text-brand-700">
                {s.studentName}
              </Link>
              <p className="text-xs text-[#6b6158]">No plan covers today</p>
            </div>
            {mayManage && businessDate ? (
              <Button size="xs" variant="primary" onClick={() => onAssign(s)}>
                <PlusIcon className="size-3.5" />
                Assign plan
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {withoutSubscription > withoutSubscriptionSample.length ? (
        <p className="text-sm text-[#5b524a]">
          Showing the first {withoutSubscriptionSample.length} of {withoutSubscription} by name.{" "}
          <Link to={`/m/${encodeURIComponent(messId)}/students?subscription=none`} className="font-semibold text-brand-700 hover:underline">
            See them all in Students
          </Link>
        </p>
      ) : null}
    </>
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

const shiftMonth = (month: string, n: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

const KINDS: Array<{ kind: MealAdjustmentKind; icon: typeof PlusIcon; tone: TileTone; charge: boolean }> = [
  { kind: "SKIP", icon: CloseIcon, tone: "stone", charge: false },
  { kind: "EXTRA_ITEM", icon: PlusIcon, tone: "brand", charge: true },
  { kind: "ITEM_REDUCTION", icon: ArrowDownIcon, tone: "leaf", charge: false },
  { kind: "EXTRA_MEAL", icon: LayersIcon, tone: "amber", charge: true },
  { kind: "GUEST_MEAL", icon: UsersIcon, tone: "brand", charge: true },
];
const KIND_LOOK = Object.fromEntries(KINDS.map((k) => [k.kind, k])) as Record<MealAdjustmentKind, (typeof KINDS)[number]>;

const TIMELINESS = { ON_TIME: "On time", LATE_OVERRIDE: "Late override", AFTER_SERVICE: "After service" } as const;

/** What an adjustment charges, when its price was copied in (credits depend on the plan rate: worked out at close). */
const chargeOf = (m: MealAdjustmentView) => (KIND_LOOK[m.kind].charge && m.unitPricePaise !== null && (!m.cancellation || m.cancellation.chargeRetained) ? m.unitPricePaise * m.quantity : null);

function Adjustments({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const clock = useAllMealTypes(messId);
  const [params, setParams] = useSearchParams();
  const asked = params.get("month");
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : (clock.data?.businessDate.slice(0, 7) ?? "");
  const askedKind = params.get("kind");
  const kind = KINDS.some((k) => k.kind === askedKind) ? (askedKind as MealAdjustmentKind) : null;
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
  const go = (patch: { month?: string; kind?: MealAdjustmentKind | null }) => {
    const p = new URLSearchParams(params);
    if (patch.month !== undefined) p.set("month", patch.month);
    if (patch.kind !== undefined) {
      if (patch.kind) p.set("kind", patch.kind);
      else p.delete("kind");
    }
    setParams(p);
  };

  const all = list.data?.items ?? [];
  const shown = kind ? all.filter((m) => m.kind === kind) : all;
  const days = useMemo(() => {
    const map = new Map<string, MealAdjustmentView[]>();
    for (const m of shown) map.set(m.date, [...(map.get(m.date) ?? []), m]);
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [shown]);

  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader
        title="Meal adjustments"
        description="Skips, extras and guest meals. They are billed when the month closes."
        actions={
          <>
            {month ? (
              <div className="flex items-center gap-1 rounded-full border border-[#e7ddd0] bg-white p-1">
                <button type="button" aria-label="Previous month" onClick={() => go({ month: shiftMonth(month, -1) })} className="grid size-8 place-items-center rounded-full text-[#5b524a] hover:bg-cream">
                  <ChevronRightIcon className="size-4 rotate-180" />
                </button>
                <label htmlFor={monthId} className="sr-only">
                  Month
                </label>
                <DateInput id={monthId} type="month" value={month} onChange={(e) => e.target.value && go({ month: e.target.value })} className="w-[10.5rem] border-0 bg-transparent text-center text-sm font-semibold text-charcoal focus:outline-none" />
                <button type="button" aria-label="Next month" onClick={() => go({ month: shiftMonth(month, 1) })} className="grid size-8 place-items-center rounded-full text-[#5b524a] hover:bg-cream">
                  <ChevronRightIcon className="size-4" />
                </button>
              </div>
            ) : null}
            {mayManage ? (
              <Button variant="primary" onClick={() => setRecording(true)} disabled={!clock.data || !accounts.data}>
                <PlusIcon className="size-[1.0625rem]" strokeWidth="2.2" />
                Record adjustment
              </Button>
            ) : null}
          </>
        }
      />

      <div role="group" aria-label="Filter by kind" className="grid grid-cols-2 gap-3.5 md:grid-cols-3 lg:grid-cols-5">
        {KINDS.map((k) => {
          const of = all.filter((m) => m.kind === k.kind);
          const money = of.reduce((sum, m) => sum + (chargeOf(m) ?? 0), 0);
          return (
            <FilterTile
              key={k.kind}
              label={ADJUSTMENT_LABEL[k.kind]}
              value={list.data ? of.length : undefined}
              hint={k.charge ? (money > 0 ? `${formatPaise(money)} to charge` : "Nothing to charge") : "Credited at close"}
              icon={k.icon}
              tone={k.tone}
              picked={kind === k.kind}
              onPick={() => go({ kind: kind === k.kind ? null : k.kind })}
            />
          );
        })}
      </div>

      <details className="group rounded-3xl border border-[#efe6da] bg-white px-5 py-4 text-sm">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-display text-[0.9375rem] font-semibold text-charcoal">
          How each one is billed
          <ChevronDownIcon className="size-4 text-[#9a8f84] transition-transform group-open:rotate-180" />
        </summary>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          {KINDS.map(({ kind: k, icon: I, tone }) => (
            <div key={k} className="flex gap-3">
              <span aria-hidden="true" className={`grid size-8 shrink-0 place-items-center rounded-xl ${TILE_TONES[tone]}`}>
                <I className="size-4" />
              </span>
              <div>
                <dt className="font-semibold text-charcoal">{ADJUSTMENT_LABEL[k]}</dt>
                <dd className="text-[#5b524a]">{ADJUSTMENT_RULE[k]}</dd>
              </div>
            </div>
          ))}
        </dl>
      </details>

      {clock.isPending || (Boolean(month) && list.isPending) ? (
        <ListSkeleton label="Loading meal adjustments…" rows={3} />
      ) : clock.isError || list.isError ? (
        <Failed title="Could not load meal adjustments" error={clock.error ?? list.error} retry={() => (void clock.refetch(), void list.refetch())} />
      ) : all.length === 0 ? (
        <EmptyState title={`No meal adjustments in ${formatMonth(month)}`} />
      ) : shown.length === 0 ? (
        <EmptyState title={`No ${ADJUSTMENT_LABEL[kind ?? "SKIP"].toLowerCase()} in ${formatMonth(month)}`} action={<Button onClick={() => go({ kind: null })}>Show every kind</Button>} />
      ) : (
        <>
          <ul aria-label="Meal adjustments" className={`${listShell} transition-opacity ${list.isPlaceholderData ? "opacity-60" : ""}`}>
            {days.flatMap(([day, rows]) =>
              rows.map((m, i) => <AdjustmentRow key={m.id} adjustment={m} day={i === 0 ? day : null} onCancel={mayManage ? setCancelling : null} />),
            )}
          </ul>
          <p className="text-xs text-[#6b6158]">
            {shown.length} {shown.length === 1 ? "adjustment" : "adjustments"} from {formatDay(range.from ?? "", "short")} to {formatDay(range.to ?? "", "short")}. Prices are per unit, copied when recorded; the amounts are posted when the month closes.
          </p>
        </>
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

/** One adjustment; the first of each day also carries the day's heading. */
function AdjustmentRow({ adjustment: m, day, onCancel }: { adjustment: MealAdjustmentView; day: string | null; onCancel: ((a: MealAdjustmentView) => void) | null }) {
  const look = KIND_LOOK[m.kind];
  const I = look.icon;
  const charge = chargeOf(m);
  return (
    <li className="text-sm">
      {day ? <h3 className={groupHeader}>{formatDay(day)}</h3> : null}
      <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5">
        <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-xl ${TILE_TONES[look.tone]}`}>
          <I className="size-[1.0625rem]" />
        </span>
        <div className="min-w-[10rem] flex-1">
          <p className="truncate">
            <span className="font-semibold text-charcoal">{ADJUSTMENT_LABEL[m.kind]}</span> · <span className="text-charcoal">{m.studentName}</span>
          </p>
          <p className="text-xs text-[#5b524a]">
            {m.mealName}
            {m.quantity > 1 ? ` · × ${m.quantity}` : ""}
            {m.itemName ? ` · ${m.itemName}` : ""}
            {m.unitPricePaise !== null ? ` · ${formatPaise(m.unitPricePaise)} per unit` : ""}
          </p>
          <p className="text-xs text-[#9a8f84]">
            {CHANNEL_LABEL[m.requestedVia]} · recorded by {m.recordedByName}
            {m.overrideReason ? ` · override: ${m.overrideReason}` : ""}
          </p>
        </div>
        {m.cancellation ? (
          <Pill tone={m.cancellation.chargeRetained ? "amber" : "stone"}>{m.cancellation.chargeRetained ? "Cancelled late — still charged" : "Cancelled"}</Pill>
        ) : (
          <Pill tone={m.timeliness === "LATE_OVERRIDE" ? "amber" : m.timeliness === "AFTER_SERVICE" ? "stone" : "leaf"}>{TIMELINESS[m.timeliness]}</Pill>
        )}
        <span className={`w-20 text-right font-semibold tabular-nums ${charge !== null ? "text-brand-700" : "text-[#9a8f84]"}`}>{charge !== null ? `+${formatPaise(charge)}` : look.charge ? "—" : "credit"}</span>
        {!m.cancellation && onCancel && m.kind !== "GUEST_MEAL" ? (
          <Button size="xs" variant="ghost" onClick={() => onCancel(m)}>
            Cancel…
          </Button>
        ) : null}
      </div>
    </li>
  );
}
