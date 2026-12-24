import { MANUALLY_REVERSIBLE_TYPES, type LedgerEntryView, type MealAdjustmentView, type SubscriptionView } from "@aaharvatika/shared";
import { BillQrDialog } from "../../../features/upi/BillQrDialog";
import { useId, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Alert } from "../../../components/ui/Alert";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { Tabs } from "../../../components/ui/Tabs";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { backLinkClass, cardClass, inputClass, labelClass, linkClass } from "../../../components/ui/styles";
import { useToast } from "../../../components/ui/Toast";
import { CancelAdjustmentDialog, RecordAdjustmentDialog } from "../../../features/billing/AdjustmentDialogs";
import { useAccount, useAccounts, useItems, useMealAdjustments, usePlans, useSubscriptions } from "../../../features/billing/billing.queries";
import { LedgerAdjustmentDialog, RecordPaymentDialog, RefundDialog, ReverseDialog, methodLabel } from "../../../features/billing/LedgerDialogs";
import { formatPaise } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { AssignPlanDialog, ChangePlanDialog, EndSubscriptionDialog, ItemChangeDialog } from "../../../features/billing/SubscriptionDialogs";
import { ADJUSTMENT_LABEL, Amount, Balance, BillingGate, ENTRY_LABEL, Failed, Section, StatCard, formatDay } from "../../../features/billing/ui";
import { useAllMealTypes } from "../../../features/publishing/publishing.queries";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, UsersIcon } from "../../../components/ui/icons";
import { Avatar, BillingHeader, FilterTile, Pill, SearchPill, Segmented, TileRow, listShell } from "../../../features/billing/look";

const FILTERS = [
  { value: "all", label: "All students", hint: "Every account", icon: UsersIcon, tone: "stone" },
  { value: "due", label: "With dues", hint: "Owe the mess", icon: ArrowUpIcon, tone: "brand" },
  { value: "credit", label: "In credit", hint: "Paid in advance", icon: ArrowDownIcon, tone: "leaf" },
  { value: "settled", label: "Settled", hint: "Nothing owed", icon: CheckIcon, tone: "amber" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

const MEMBER_LABEL = { ACTIVE: null, INACTIVE: "Deactivated", WRONG_NUMBER: "Wrong number" } as const;

const inFilter = (f: Filter, balance: number) => (f === "all" ? true : f === "due" ? balance > 0 : f === "credit" ? balance < 0 : balance === 0);

// ── List ───────────────────────────────────────────────────────────────────────────────────────────────

export function AccountsPage() {
  return <BillingGate>{({ messId, mayRecord }) => <Accounts messId={messId} mayRecord={mayRecord} />}</BillingGate>;
}

function Accounts({ messId, mayRecord }: { messId: string; mayRecord: boolean }) {
  const [params, setParams] = useSearchParams();
  const asked = params.get("status");
  const status: Filter = FILTERS.some((f) => f.value === asked) ? (asked as Filter) : "all";
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"due" | "name">("due");
  const [paying, setPaying] = useState<{ memberId: string; studentName: string } | null>(null);
  const list = useAccounts(messId, status);
  const everyone = useAccounts(messId, "all");
  const clock = useAllMealTypes(messId);
  const toast = useToast();
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = (list.data?.accounts ?? []).filter((a) => !q || a.studentName.toLowerCase().includes(q));
    return [...rows].sort((a, b) => (sort === "due" ? b.balancePaise - a.balancePaise : 0) || a.studentName.localeCompare(b.studentName));
  }, [list.data, search, sort]);
  const pick = (f: Filter) => {
    const p = new URLSearchParams(params);
    if (f === "all") p.delete("status");
    else p.set("status", f);
    setParams(p);
  };

  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader title="Student accounts" description="Every student's balance: what they owe, or what they paid in advance." />
      <TileRow label="Filter accounts">
        {FILTERS.map((f) => {
          const count = everyone.data?.accounts.filter((a) => inFilter(f.value, a.balancePaise)).length;
          const money = f.value === "due" ? everyone.data?.totals.duePaise : f.value === "credit" ? everyone.data?.totals.creditPaise : undefined;
          return (
            <FilterTile
              key={f.value}
              label={f.label}
              value={count}
              hint={money !== undefined ? `${formatPaise(money)} in all` : f.hint}
              icon={f.icon}
              tone={f.tone}
              picked={status === f.value}
              onPick={() => pick(f.value)}
            />
          );
        })}
      </TileRow>
      <div className="flex flex-wrap items-center gap-3">
        <SearchPill label="Search students" value={search} onChange={setSearch} placeholder="Search by name" />
        <Segmented
          label="Sort accounts"
          options={[
            { value: "due", label: "Highest due" },
            { value: "name", label: "Name" },
          ]}
          value={sort}
          onChange={setSort}
        />
      </div>
      {list.isPending ? (
        <ListSkeleton label="Loading student accounts…" rows={4} />
      ) : list.isError ? (
        <Failed title="Could not load student accounts" error={list.error} retry={() => void list.refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState title={search ? "No student matches that search" : "No student accounts here"} />
      ) : (
        <>
          <p className="-mt-2 text-sm text-[#5b524a]">
            {shown.length} {shown.length === 1 ? "student" : "students"} · due <span className="font-semibold text-charcoal">{formatPaise(list.data.totals.duePaise)}</span> · credit{" "}
            <span className="font-semibold text-charcoal">{formatPaise(list.data.totals.creditPaise)}</span>
          </p>
          <ul aria-label="Student accounts" className={`${listShell} transition-opacity ${list.isPlaceholderData ? "opacity-60" : ""}`}>
            {shown.map((a) => (
              <li key={a.memberId} className="flex flex-wrap items-center gap-3 px-5 py-3.5 text-sm">
                <Avatar id={a.memberId} name={a.studentName} />
                <div className="min-w-0 flex-1">
                  <Link to={billingPaths.account(messId, a.memberId)} className="block truncate font-semibold text-charcoal hover:text-brand-700">
                    {a.studentName}
                  </Link>
                  {MEMBER_LABEL[a.memberStatus] ? <span className="text-xs text-[#6b6158]">{MEMBER_LABEL[a.memberStatus]}</span> : null}
                </div>
                {a.balancePaise > 0 ? (
                  <Pill tone="due">Due {formatPaise(a.balancePaise)}</Pill>
                ) : a.balancePaise < 0 ? (
                  <Pill tone="credit">Credit {formatPaise(-a.balancePaise)}</Pill>
                ) : (
                  <Pill tone="stone">Settled</Pill>
                )}
                {mayRecord && a.balancePaise > 0 && clock.data ? (
                  <Button size="xs" onClick={() => setPaying({ memberId: a.memberId, studentName: a.studentName })} aria-label={`Record a payment from ${a.studentName}`}>
                    Record payment
                  </Button>
                ) : null}
                <Link to={billingPaths.account(messId, a.memberId)} aria-label={`Open ${a.studentName}'s account`} className="grid size-8 place-items-center rounded-full text-[#9a8f84] hover:bg-cream hover:text-brand-700">
                  <ChevronRightIcon className="size-4" />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {paying && clock.data ? (
        <RecordPaymentDialog
          messId={messId}
          memberId={paying.memberId}
          studentName={paying.studentName}
          businessDate={clock.data.businessDate}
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

// ── One student ────────────────────────────────────────────────────────────────────────────────────────

type Dialog =
  | { kind: "payment" }
  | { kind: "refund" }
  | { kind: "adjust" }
  | { kind: "reverse"; entry: LedgerEntryView }
  | { kind: "assign" }
  | { kind: "change"; sub: SubscriptionView }
  | { kind: "end"; sub: SubscriptionView }
  | { kind: "portion"; sub: SubscriptionView }
  | { kind: "meal" }
  | { kind: "cancelMeal"; adjustment: MealAdjustmentView };

export function AccountPage() {
  const { memberId = "" } = useParams();
  return <BillingGate>{(access) => <Account key={memberId} memberId={memberId} {...access} />}</BillingGate>;
}

function Account({ messId, memberId, mayManage, mayRecord }: { messId: string; memberId: string; mayManage: boolean; mayRecord: boolean }) {
  const account = useAccount(messId, memberId);
  const subs = useSubscriptions(messId, memberId, "all");
  const clock = useAllMealTypes(messId);
  const plans = usePlans(messId);
  const items = useItems(messId);
  const businessDate = clock.data?.businessDate ?? "";
  const monthStart = businessDate ? `${businessDate.slice(0, 7)}-01` : undefined;
  // Last month, this month and next month (the server defaults to one month).
  const meals = useMealAdjustments(
    messId,
    { memberId, from: monthStart ? shiftMonths(monthStart, -1) : undefined, to: monthStart ? dayBefore(shiftMonths(monthStart, 2)) : undefined },
    Boolean(monthStart),
  );
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [upiOpen, setUpiOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (message: string) => {
    setDialog(null);
    setNotice(null);
    toast.show("success", message);
  };

  const back = (
    <nav aria-label="Billing" className="text-sm">
      <Link to={billingPaths.accounts(messId)} className={backLinkClass} aria-label="Back to Student accounts" title="Back to Student accounts">
        <ArrowLeftIcon className="size-4" />
      </Link>
    </nav>
  );
  if (account.isPending || clock.isPending) {
    return (
      <div className="space-y-5">
        {back}
        <ListSkeleton label="Loading the account…" rows={4} />
      </div>
    );
  }
  if (account.isError || clock.isError) {
    return (
      <div className="space-y-5">
        {back}
        <Failed title="Could not load this account" error={account.error ?? clock.error} retry={() => (void account.refetch(), void clock.refetch())} />
      </div>
    );
  }
  const a = account.data;
  const name = a.account.studentName;
  const mealOptions = clock.data.items.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name }));
  const current = subs.data?.subscriptions.find((s) => s.status === "ACTIVE" || s.status === "UPCOMING") ?? null;
  const reversed = new Set(a.entries.map((e) => e.reversesEntryId).filter(Boolean));

  return (
    <div className="space-y-5">
      {back}
      <PageHeader
        title={name}
        eyebrow="Student account"
        description={a.account.memberStatus === "ACTIVE" ? null : a.account.memberStatus === "INACTIVE" ? "Deactivated student: dues can still be settled." : "Wrong-number record: record money on the corrected student."}
        actions={
          <>
            {a.duePaise > 0 && a.account.memberStatus !== "WRONG_NUMBER" ? (
              <Button size="sm" onClick={() => setUpiOpen(true)}>
                UPI QR
              </Button>
            ) : null}
            {mayRecord ? (
              <>
                <Button variant="primary" size="sm" onClick={() => setDialog({ kind: "payment" })} disabled={a.account.memberStatus === "WRONG_NUMBER"}>
                  Record payment
                </Button>
                <Button size="sm" onClick={() => setDialog({ kind: "refund" })}>
                  Refund
                </Button>
              </>
            ) : null}
            {mayManage ? (
              <Button size="sm" onClick={() => setDialog({ kind: "adjust" })}>
                Ledger adjustment
              </Button>
            ) : null}
          </>
        }
      />
      {notice ? <Alert tone="info">{notice}</Alert> : null}
      {upiOpen ? <BillQrDialog messId={messId} memberId={a.account.memberId} onClose={() => setUpiOpen(false)} /> : null}

      <section aria-label="Balance" className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Balance (posted)">
          <Balance paise={a.account.balancePaise} />
        </StatCard>
        <StatCard label="Due">{formatPaise(a.duePaise)}</StatCard>
        <StatCard label="Credit">{formatPaise(a.creditPaise)}</StatCard>
      </section>
      <p className="text-xs text-slate-600">
        Skip and closure credits and add-on charges are posted when the month closes; until then they are pending settlement and not part of this balance.
      </p>

      <Tabs
        label="Account details"
        tabs={[
          { id: "subscription", label: "Subscription", content: (
            <>
      <Section
        title="Subscription"
        actions={
          mayManage ? (
            current ? (
              <>
                <Button size="xs" onClick={() => setDialog({ kind: "change", sub: current })}>
                  Change plan
                </Button>
                {current.endsOn === null ? (
                  <Button size="xs" onClick={() => setDialog({ kind: "end", sub: current })}>
                    End
                  </Button>
                ) : null}
                <Button size="xs" onClick={() => setDialog({ kind: "portion", sub: current })}>
                  Portion change
                </Button>
              </>
            ) : a.account.memberStatus === "ACTIVE" ? (
              <Button size="xs" variant="primary" onClick={() => setDialog({ kind: "assign" })}>
                Assign plan
              </Button>
            ) : null
          ) : null
        }
      >
        {subs.isPending ? (
          <ListSkeleton label="Loading subscriptions…" rows={1} />
        ) : subs.isError ? (
          <Failed title="Could not load subscriptions" error={subs.error} retry={() => void subs.refetch()} />
        ) : subs.data.subscriptions.length === 0 ? (
          <p className="text-sm text-slate-600">No meal plan yet.</p>
        ) : (
          <SubscriptionHistory subs={subs.data.subscriptions} />
        )}
      </Section>

            </>
          ) },
          { id: "meals", label: "Meal adjustments", content: (
            <>
      <Section
        title="Meal adjustments"
        actions={
          mayManage && a.account.memberStatus !== "WRONG_NUMBER" ? (
            <Button size="xs" onClick={() => setDialog({ kind: "meal" })}>
              Record adjustment
            </Button>
          ) : null
        }
      >
        {meals.isPending ? (
          <ListSkeleton label="Loading meal adjustments…" rows={1} />
        ) : meals.isError ? (
          <Failed title="Could not load meal adjustments" error={meals.error} retry={() => void meals.refetch()} />
        ) : meals.data.items.length === 0 ? (
          <p className="text-sm text-slate-600">No skips, extras or guest meals from last month to next month.</p>
        ) : (
          <AdjustmentList items={meals.data.items} timeZone={meals.data.timeZone} onCancel={mayManage ? (adjustment) => setDialog({ kind: "cancelMeal", adjustment }) : null} />
        )}
      </Section>

            </>
          ) },
          { id: "ledger", label: "Ledger", content: (
            <>
      <Section title="Ledger">
        {a.entries.length === 0 ? (
          <p className="text-sm text-slate-600">No entries yet.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-2 font-semibold sm:px-2">Posted</th>
                  <th className="px-2 py-2 font-semibold">Entry</th>
                  <th className="px-2 py-2 font-semibold">For</th>
                  <th className="px-2 py-2 text-right font-semibold">Amount</th>
                  <th className="px-2 py-2 font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {[...a.entries].reverse().map((e) => {
                  const reversible = (MANUALLY_REVERSIBLE_TYPES as readonly string[]).includes(e.type) && !e.reversedByEntryId && !reversed.has(e.id);
                  return (
                    <tr key={e.id}>
                      <td className="whitespace-nowrap px-4 py-2 sm:px-2">{formatDay(e.postedOn, "short")}</td>
                      <td className="px-2 py-2">
                        <span className="font-medium">{ENTRY_LABEL[e.type]}</span>
                        {e.reversedByEntryId ? (
                          <Badge tone="neutral" className="ml-2">
                            Reversed
                          </Badge>
                        ) : null}
                        {e.reason ? <span className="block text-xs text-slate-600">{e.reason}</span> : null}
                      </td>
                      <td className="px-2 py-2 text-xs text-slate-600">{e.serviceDate ? formatDay(e.serviceDate, "short") : (e.recordedBy ?? "Automatic")}</td>
                      <td className="px-2 py-2 text-right">
                        <Amount paise={e.amountPaise} signed />
                      </td>
                      <td className="px-2 py-2 text-right">
                        {reversible && (mayRecord || (e.type === "ADJUSTMENT" && mayManage)) ? (
                          <Button size="xs" variant="ghost" onClick={() => setDialog({ kind: "reverse", entry: e })}>
                            Reverse
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

            </>
          ) },
          { id: "payments", label: "Payments & refunds", content: (
            <>
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Payments">
          {a.payments.length === 0 ? (
            <p className="text-sm text-slate-600">No payments recorded.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {a.payments.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="font-mono tabular-nums font-semibold">{formatPaise(p.amountPaise)}</span>
                  <span>{methodLabel(p.method)}</span>
                  <span className="text-xs text-slate-600">{formatDay(p.receivedOn, "short")}</span>
                  {p.reversed ? <Badge tone="danger">Reversed</Badge> : <Badge tone="success">Received</Badge>}
                  {p.possibleDuplicateOf ? <Badge tone="warning">Possible duplicate</Badge> : null}
                  {p.refundedPaise > 0 ? <span className="text-xs text-slate-600">Refunded {formatPaise(p.refundedPaise)}</span> : null}
                  {p.reference ? <span className="w-full text-xs text-slate-600">Ref. {p.reference}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Refunds">
          {a.refunds.length === 0 ? (
            <p className="text-sm text-slate-600">No refunds.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {a.refunds.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="font-mono tabular-nums font-semibold">{formatPaise(r.amountPaise)}</span>
                  <span>{methodLabel(r.method)}</span>
                  <span className="text-xs text-slate-600">{formatDay(r.paidOn, "short")}</span>
                  {r.reversed ? <Badge tone="danger">Reversed</Badge> : null}
                  <span className="w-full text-xs text-slate-600">{r.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

            </>
          ) },
        ]}
      />

      {dialog?.kind === "payment" ? <RecordPaymentDialog messId={messId} memberId={memberId} studentName={name} businessDate={businessDate} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "refund" ? <RefundDialog messId={messId} memberId={memberId} studentName={name} businessDate={businessDate} account={a} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "adjust" ? <LedgerAdjustmentDialog messId={messId} memberId={memberId} studentName={name} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "reverse" ? <ReverseDialog messId={messId} entry={dialog.entry} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "assign" ? (
        <AssignPlanDialog messId={messId} memberId={memberId} studentName={name} plans={plans.data?.plans ?? []} businessDate={businessDate} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === "change" ? <ChangePlanDialog messId={messId} subscription={dialog.sub} plans={plans.data?.plans ?? []} businessDate={businessDate} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "end" ? <EndSubscriptionDialog messId={messId} subscription={dialog.sub} businessDate={businessDate} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "portion" ? (
        <ItemChangeDialog messId={messId} subscription={dialog.sub} items={items.data?.items ?? []} mealOptions={mealOptions} businessDate={businessDate} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === "meal" ? (
        <RecordAdjustmentDialog
          messId={messId}
          students={[]}
          fixedStudent={{ id: memberId, name }}
          mealOptions={mealOptions}
          items={items.data?.items ?? []}
          businessDate={businessDate}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog?.kind === "cancelMeal" ? <CancelAdjustmentDialog messId={messId} adjustment={dialog.adjustment} timeZone={clock.data.timeZone} onClose={() => setDialog(null)} onDone={done} /> : null}
    </div>
  );
}

const SUB_TONE = { ACTIVE: "success", UPCOMING: "brand", ENDED: "neutral", CANCELLED: "neutral" } as const;
const SUB_LABEL = { ACTIVE: "Active", UPCOMING: "Upcoming", ENDED: "Ended", CANCELLED: "Cancelled" } as const;

export function SubscriptionHistory({ subs }: { subs: SubscriptionView[] }) {
  return (
    <ul className="divide-y divide-line text-sm">
      {subs.map((s) => (
        <li key={s.id} className="space-y-1 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{s.plan.planName}</span>
            <span className="text-slate-600">
              v{s.plan.version} · {formatPaise(s.plan.pricePaise)}/month
            </span>
            <Badge tone={SUB_TONE[s.status]}>{SUB_LABEL[s.status]}</Badge>
          </div>
          <p className="text-xs text-slate-600">
            {formatDay(s.startsOn, "short")} → {s.endsOn ? formatDay(s.endsOn, "short") : "open-ended"}
            {s.replacesSubscriptionId ? " · plan change" : ""}
          </p>
          {s.itemChanges.length > 0 ? (
            <ul className="text-xs text-slate-700">
              {s.itemChanges.map((c) => (
                <li key={c.id}>
                  {c.quantityDelta > 0 ? `+${c.quantityDelta}` : c.quantityDelta === 0 ? "Back to normal:" : c.quantityDelta} {c.itemName} at {c.mealName} from {formatDay(c.effectiveFrom, "short")}
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const TIMELINESS = { ON_TIME: "On time", LATE_OVERRIDE: "Late override", AFTER_SERVICE: "After service" } as const;

export function AdjustmentList({ items, timeZone, onCancel, showStudent = false }: { items: MealAdjustmentView[]; timeZone: string; onCancel: ((a: MealAdjustmentView) => void) | null; showStudent?: boolean }) {
  void timeZone;
  return (
    <ul aria-label="Meal adjustments" className="divide-y divide-line text-sm">
      {items.map((m) => (
        <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
          <span className="font-medium">{ADJUSTMENT_LABEL[m.kind]}</span>
          {showStudent ? <span className="text-slate-700">{m.studentName}</span> : null}
          <span className="text-slate-600">
            {m.mealName} · {formatDay(m.date, "short")}
          </span>
          {m.quantity > 1 ? <span className="text-slate-600">× {m.quantity}</span> : null}
          {m.itemName ? <span className="text-slate-600">{m.itemName}</span> : null}
          {m.unitPricePaise !== null ? <span className="text-xs text-slate-600">{formatPaise(m.unitPricePaise)} per unit</span> : null}
          <Badge tone={m.timeliness === "LATE_OVERRIDE" ? "warning" : "neutral"}>{TIMELINESS[m.timeliness]}</Badge>
          {m.cancellation ? (
            <Badge tone={m.cancellation.chargeRetained ? "warning" : "neutral"}>{m.cancellation.chargeRetained ? "Cancelled late — still charged" : "Cancelled"}</Badge>
          ) : onCancel && m.kind !== "GUEST_MEAL" ? (
            <Button size="xs" variant="ghost" className="ml-auto" onClick={() => onCancel(m)}>
              Cancel…
            </Button>
          ) : null}
          {m.overrideReason ? <span className="w-full text-xs text-slate-600">Override: {m.overrideReason}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** "2026-12-01" shifted by whole months (first of month in, first of month out). */
function shiftMonths(firstOfMonth: string, n: number): string {
  const d = new Date(`${firstOfMonth}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
