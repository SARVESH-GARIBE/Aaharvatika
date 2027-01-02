import { ledgerAdjustmentRequestSchema, PERMISSIONS, recordRefundRequestSchema, type AccountDetailResponse, type BillingPlanView, type SubscriptionView } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { localDate } from "../lib/id";
import { parseRupees } from "../lib/money";
import { useActiveMess } from "../mess/ActiveMess";
import { listMealTypes } from "../notify/notify.api";
import { Body, Button, Card, Chip, EmptyState, Field, ListRow, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { useBillingMutation } from "./billing.queries";
import { Choice, FormSheet, isDate, useProblem } from "./form";
import { useIdempotencyKey } from "./idempotency";
import * as api from "./setup.api";

const planOptions = (plans: BillingPlanView[]) => plans.map((p) => ({ value: p.currentVersion.id, label: `${p.name} — ${formatPaise(p.currentVersion.pricePaise)}` }));
const span = (s: SubscriptionView) => `${s.plan.planName} v${s.plan.version} · from ${formatDay(s.startsOn)}${s.endsOn ? ` to ${formatDay(s.endsOn)}` : ""}`;

export function SubscriptionsScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const [all, setAll] = useState(false);
  const subs = useQuery({ queryKey: ["mess", active.messId, "billing", "subscriptions", all], queryFn: ({ signal }) => api.listSubscriptions(active.messId, { status: all ? "all" : "current" }, signal) });
  return (
    <Page>
      <ChipRow>
        <Chip label="Current and upcoming" on={!all} onPress={() => setAll(false)} />
        <Chip label="All" on={all} onPress={() => setAll(true)} />
      </ChipRow>
      <Body tone="muted">Open a student to assign, change or end a plan.</Body>
      {subs.isPending ? <Splash /> : null}
      {subs.isError && !subs.data ? <Body tone="error">{describeError(subs.error).message}</Body> : null}
      {subs.data && subs.data.subscriptions.length === 0 ? <EmptyState text="No subscriptions." /> : null}
      {subs.data?.subscriptions.map((s) => (
        <ListRow key={s.id} title={s.studentName} subtitle={span(s)} accessibilityLabel={`Open ${s.studentName}`} onPress={() => router.push({ pathname: "/billing/account/[memberId]", params: { memberId: s.memberId, messId: active.messId } })} />
      ))}
    </Page>
  );
}

type Open = { kind: "assign" } | { kind: "refund" } | { kind: "adjust" } | { kind: "change" | "end" | "portion"; sub: SubscriptionView };

/** The student's plan, refunds and balance corrections: the parts of an account that change what is owed. */
export function AccountManage({ messId, account, onDone }: { messId: string; account: AccountDetailResponse; onDone: (message: string) => void }) {
  const { active } = useActiveMess();
  const mayManage = can(active.role, PERMISSIONS.BILLING_MANAGE) && account.account.memberStatus !== "WRONG_NUMBER";
  const memberId = account.account.memberId;
  const name = account.account.studentName;
  const [open, setOpen] = useState<Open | null>(null);
  const subs = useQuery({ queryKey: ["mess", messId, "billing", "subscriptions", memberId], queryFn: ({ signal }) => api.listSubscriptions(messId, { memberId, status: "current" }, signal) });
  const plans = useQuery({ queryKey: ["mess", messId, "billing", "plans", false], queryFn: ({ signal }) => api.listPlans(messId, "exclude", signal), enabled: mayManage });
  const clock = useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listMealTypes(messId, signal), enabled: mayManage });
  const today = clock.data?.businessDate ?? localDate();
  const done = (message: string) => {
    setOpen(null);
    onDone(message);
  };
  const close = () => setOpen(null);
  const activePlans = (plans.data?.plans ?? []).filter((p) => !p.archivedAt);

  return (
    <Card title="Plan and corrections">
      {subs.isError ? <Body tone="error">{describeError(subs.error).message}</Body> : null}
      {subs.data && subs.data.subscriptions?.length === 0 ? <Body tone="muted">No current plan.</Body> : null}
      {subs.data?.subscriptions?.map((s) => (
        <Card key={s.id} label={s.plan.planName}>
          <Body>{span(s)}</Body>
          {mayManage && !s.endsOn ? (
            <>
              <Button label="Change plan" variant="secondary" onPress={() => setOpen({ kind: "change", sub: s })} />
              <Button label="Portion change" variant="secondary" onPress={() => setOpen({ kind: "portion", sub: s })} />
              <Button label="End plan" variant="danger" onPress={() => setOpen({ kind: "end", sub: s })} />
            </>
          ) : null}
        </Card>
      ))}
      {mayManage ? (
        <>
          <Button label="Assign a plan" variant="secondary" onPress={() => setOpen({ kind: "assign" })} />
          <Button label="Refund" variant="secondary" onPress={() => setOpen({ kind: "refund" })} />
          <Button label="Correct balance" variant="secondary" onPress={() => setOpen({ kind: "adjust" })} />
        </>
      ) : null}
      {open?.kind === "assign" ? <AssignSheet messId={messId} memberId={memberId} name={name} plans={activePlans} today={today} onClose={close} onDone={done} /> : null}
      {open?.kind === "change" ? <ChangeSheet messId={messId} sub={open.sub} plans={activePlans.filter((p) => p.currentVersion.id !== open.sub.plan.planVersionId)} today={today} onClose={close} onDone={done} /> : null}
      {open?.kind === "end" ? <EndSheet messId={messId} sub={open.sub} today={today} onClose={close} onDone={done} /> : null}
      {open?.kind === "portion" ? <PortionSheet messId={messId} sub={open.sub} today={today} mealTypes={clock.data?.items ?? []} onClose={close} onDone={done} /> : null}
      {open?.kind === "refund" ? <RefundSheet messId={messId} account={account} today={today} onClose={close} onDone={done} /> : null}
      {open?.kind === "adjust" ? <CorrectSheet messId={messId} memberId={memberId} name={name} onClose={close} onDone={done} /> : null}
    </Card>
  );
}

type Done = { onClose: () => void; onDone: (message: string) => void };

function AssignSheet({ messId, memberId, name, plans, today, onClose, onDone }: Done & { messId: string; memberId: string; name: string; plans: BillingPlanView[]; today: string }) {
  const [versionId, setVersionId] = useState(plans[0]?.currentVersion.id ?? "");
  const [startsOn, setStartsOn] = useState(today);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, () => api.createSubscription(messId, { memberId, planVersionId: versionId, startsOn: startsOn.trim() }));
  return (
    <FormSheet title={`Assign a plan — ${name}`} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Save plan" disabled={!versionId} onSubmit={() => (isDate(startsOn) ? (setProblem(null), save.mutate(undefined, { onSuccess: () => onDone("Plan assigned.") })) : setProblem("Enter a date as YYYY-MM-DD"))}>
      {plans.length === 0 ? <Body>There is no active plan yet. Create one under Plans and items.</Body> : <Choice label="Plan" value={versionId} onChange={setVersionId} options={planOptions(plans)} />}
      <Field label="Starts on" hint="YYYY-MM-DD" value={startsOn} onChangeText={setStartsOn} />
      <Body tone="muted">If that month is already open, the prorated fee is posted at once. The server calculates it.</Body>
    </FormSheet>
  );
}

function ChangeSheet({ messId, sub, plans, today, onClose, onDone }: Done & { messId: string; sub: SubscriptionView; plans: BillingPlanView[]; today: string }) {
  const [versionId, setVersionId] = useState(plans[0]?.currentVersion.id ?? "");
  const [from, setFrom] = useState(today > sub.startsOn ? today : sub.startsOn);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, () => api.changePlan(messId, sub.id, { planVersionId: versionId, effectiveFrom: from.trim() }));
  return (
    <FormSheet title={`Change plan — ${sub.studentName}`} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Save change" disabled={!versionId} onSubmit={() => (isDate(from) ? (setProblem(null), save.mutate(undefined, { onSuccess: () => onDone("Plan changed.") })) : setProblem("Enter a date as YYYY-MM-DD"))}>
      {plans.length === 0 ? <Body>There is no other active plan to move to.</Body> : <Choice label="New plan" value={versionId} onChange={setVersionId} options={planOptions(plans)} />}
      <Field label="New plan from" hint="YYYY-MM-DD" value={from} onChangeText={setFrom} />
      <Body tone="muted">The current plan ends the day before. Standing portion changes reset. Dates in a closed month are refused.</Body>
    </FormSheet>
  );
}

function EndSheet({ messId, sub, today, onClose, onDone }: Done & { messId: string; sub: SubscriptionView; today: string }) {
  const [endsOn, setEndsOn] = useState(today >= sub.startsOn ? today : sub.startsOn);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, () => api.endSubscription(messId, sub.id, endsOn.trim()));
  return (
    <FormSheet title={`End plan — ${sub.studentName}`} danger onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Confirm end" onSubmit={() => (isDate(endsOn) ? (setProblem(null), save.mutate(undefined, { onSuccess: () => onDone("Plan ended.") })) : setProblem("Enter a date as YYYY-MM-DD"))}>
      <Body>{span(sub)}</Body>
      <Field label="Last day covered" hint="YYYY-MM-DD. It can be ended only once." value={endsOn} onChangeText={setEndsOn} />
      <Body tone="muted">Fees already posted for open months are prorated by the server.</Body>
    </FormSheet>
  );
}

function PortionSheet({ messId, sub, today, mealTypes, onClose, onDone }: Done & { messId: string; sub: SubscriptionView; today: string; mealTypes: { id: string; name: string; archived: boolean }[] }) {
  const items = useQuery({ queryKey: ["mess", messId, "billing", "items", false], queryFn: ({ signal }) => api.listItems(messId, "exclude", signal) });
  const portions = (items.data?.items ?? []).filter((i) => i.kind === "PORTION" && !i.archivedAt);
  const [itemId, setItemId] = useState("");
  const [mealTypeId, setMealTypeId] = useState("");
  const [delta, setDelta] = useState("1");
  const [from, setFrom] = useState(today > sub.startsOn ? today : sub.startsOn);
  const [problem, setProblem] = useProblem();
  const item = portions.find((i) => i.id === itemId) ?? portions[0];
  const meals = mealTypes.filter((t) => !t.archived && item?.currentVersion.mealTypes.some((m) => m.mealTypeId === t.id));
  const save = useBillingMutation(messId, (quantityDelta: number) => api.addItemChange(messId, sub.id, { itemVersionId: item!.currentVersion.id, mealTypeId, quantityDelta, effectiveFrom: from.trim() }));
  function submit() {
    const n = Number(delta);
    const wrong = !Number.isInteger(n) || n < -20 || n > 20 ? "A whole number from −20 to 20" : !item || !meals.some((m) => m.id === mealTypeId) || !isDate(from) ? "Choose an item, a meal and a date" : null;
    setProblem(wrong);
    if (!wrong) save.mutate(n, { onSuccess: () => onDone("Portion change saved.") });
  }
  return (
    <FormSheet title={`Portion change — ${sub.studentName}`} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Save portion" disabled={!item} onSubmit={submit}>
      {items.data && portions.length === 0 ? <Body>There is no active portion item. Create one under Plans and items.</Body> : null}
      <Choice label="Item" value={item?.id ?? ""} onChange={(v) => (setItemId(v), setMealTypeId(""))} options={portions.map((i) => ({ value: i.id, label: i.name }))} />
      <Choice label="Meal" value={mealTypeId} onChange={setMealTypeId} options={meals.map((m) => ({ value: m.id, label: m.name }))} />
      <Field label="Units per meal (more or fewer)" keyboardType="numbers-and-punctuation" value={delta} onChangeText={setDelta} />
      <Field label="From" hint="YYYY-MM-DD" value={from} onChangeText={setFrom} />
      <Body tone="muted">Charged or credited at month close, only on meals actually collected.</Body>
    </FormSheet>
  );
}

const METHODS = [{ value: "CASH", label: "Cash" }, { value: "UPI", label: "UPI" }, { value: "BANK_TRANSFER", label: "Bank transfer" }, { value: "OTHER", label: "Other" }] as const;

function RefundSheet({ messId, account, today, onClose, onDone }: Done & { messId: string; account: AccountDetailResponse; today: string }) {
  const refundable = account.payments.filter((p) => p.refundablePaise > 0);
  const [paymentId, setPaymentId] = useState(refundable[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<(typeof METHODS)[number]["value"]>("CASH");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useProblem();
  const idem = useIdempotencyKey();
  const memberId = account.account.memberId;
  const save = useBillingMutation(messId, (v: { body: Parameters<typeof api.recordRefund>[2]; key: string }) => api.recordRefund(messId, memberId, v.body, v.key));
  const payment = refundable.find((p) => p.id === paymentId);
  function submit() {
    const paise = parseRupees(amount);
    const r = recordRefundRequestSchema.safeParse({ paymentId, amountPaise: paise ?? -1, method, reference, paidOn: paidOn.trim(), reason });
    setProblem(paise === null ? "Enter an amount in rupees" : r.success ? null : (r.error.issues[0]?.message ?? "Check the values"));
    if (paise === null || !r.success) return;
    save.mutate({ body: r.data, key: idem.keyFor({ memberId, ...r.data }) }, { onSuccess: (res) => (idem.reset(), onDone(`Refund of ${formatPaise(res.refund.amountPaise)} recorded.`)) });
  }
  return (
    <FormSheet title={`Refund — ${account.account.studentName}`} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Record refund" disabled={refundable.length === 0} onSubmit={submit}>
      {refundable.length === 0 ? <Body>Nothing can be refunded now. A refund needs a received payment and an account in credit.</Body> : null}
      <Choice label="Against payment" value={paymentId} onChange={setPaymentId} options={refundable.map((p) => ({ value: p.id, label: `${formatPaise(p.amountPaise)} on ${formatDay(p.receivedOn)}` }))} />
      {payment ? <Body tone="muted">{`At most ${formatPaise(payment.refundablePaise)} can be refunded.`}</Body> : null}
      <Field label="Amount (₹)" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      <Choice label="Paid back by" value={method} onChange={setMethod} options={[...METHODS]} />
      <Field label="Reference (optional)" value={reference} onChangeText={setReference} />
      <Field label="Paid on" hint="YYYY-MM-DD" value={paidOn} onChangeText={setPaidOn} />
      <Field label="Reason" value={reason} onChangeText={setReason} />
    </FormSheet>
  );
}

function CorrectSheet({ messId, memberId, name, onClose, onDone }: Done & { messId: string; memberId: string; name: string }) {
  const [direction, setDirection] = useState<"credit" | "charge">("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useProblem();
  const idem = useIdempotencyKey();
  const save = useBillingMutation(messId, (v: { body: { amountPaise: number; reason: string }; key: string }) => api.recordLedgerAdjustment(messId, memberId, v.body, v.key));
  function submit() {
    const paise = parseRupees(amount);
    const r = ledgerAdjustmentRequestSchema.safeParse({ amountPaise: paise === null ? 0 : direction === "credit" ? -paise : paise, reason });
    setProblem(paise === null ? "Enter an amount in rupees" : r.success ? null : (r.error.issues[0]?.message ?? "Check the values"));
    if (paise === null || !r.success) return;
    save.mutate({ body: r.data, key: idem.keyFor({ memberId, ...r.data }) }, { onSuccess: () => (idem.reset(), onDone("Balance corrected.")) });
  }
  return (
    <FormSheet title={`Correct balance — ${name}`} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit="Record correction" onSubmit={submit}>
      <Choice label="Direction" value={direction} onChange={setDirection} options={[{ value: "credit", label: "Credit: owes less" }, { value: "charge", label: "Charge: owes more" }]} />
      <Field label="Amount (₹)" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      <Field label="Reason" hint="Kept with the entry. 3–300 characters." value={reason} onChangeText={setReason} />
    </FormSheet>
  );
}
