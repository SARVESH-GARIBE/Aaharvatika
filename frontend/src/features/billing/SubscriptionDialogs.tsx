import type { BillingItemView, BillingPlanView, SubscriptionView } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import * as billingApi from "./billing.api";
import { useBillingMutation } from "./billing.queries";
import { formatPaise } from "./money";
import { FormDialog, Select, TextInput, formatDay, weekdaysLabel } from "./ui";

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const planOption = (p: BillingPlanView) => ({ value: p.currentVersion.id, label: `${p.name} — ${formatPaise(p.currentVersion.pricePaise)}/month (v${p.currentVersion.version})` });

function PlanSummary({ plan }: { plan: BillingPlanView | undefined }) {
  if (!plan) return null;
  return (
    <ul className="rounded-md bg-canvas px-3 py-2 text-xs text-slate-700">
      {plan.currentVersion.meals.map((m) => (
        <li key={m.mealTypeId}>
          {m.mealName}: {formatPaise(m.ratePaise)} per meal · {weekdaysLabel(m.weekdays)}
        </li>
      ))}
    </ul>
  );
}

/** A student joins a plan (the plan's CURRENT version is pinned for the subscription's lifetime). */
export function AssignPlanDialog({ messId, memberId, studentName, plans, businessDate, onClose, onDone }: {
  messId: string;
  memberId: string;
  studentName: string;
  plans: BillingPlanView[];
  businessDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const active = plans.filter((p) => !p.archivedAt);
  const [versionId, setVersionId] = useState(active[0]?.currentVersion.id ?? "");
  const [startsOn, setStartsOn] = useState(businessDate);
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (body: { memberId: string; planVersionId: string; startsOn: string }) => billingApi.createSubscription(messId, body));
  if (active.length === 0) {
    return (
      <FormDialog title={`Assign a plan — ${studentName}`} onClose={onClose} pending={false} error={null} submitLabel="Assign plan" onSubmit={onClose} submitDisabled>
        <Alert tone="info">There is no active plan yet. Create one in Plans &amp; items first.</Alert>
      </FormDialog>
    );
  }
  return (
    <FormDialog
      title={`Assign a plan — ${studentName}`}
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="Assign plan"
      onSubmit={() => {
        if (!isDate(startsOn)) return setError("Choose a start date");
        save.mutate({ memberId, planVersionId: versionId, startsOn }, { onSuccess: () => onDone("Plan assigned.") });
      }}
    >
      <Select label="Plan" value={versionId} onChange={setVersionId} options={active.map(planOption)} />
      <PlanSummary plan={active.find((p) => p.currentVersion.id === versionId)} />
      <TextInput label="Starts on" type="date" value={startsOn} onChange={(v) => (setStartsOn(v), setError(null))} error={error} />
      <p className="text-xs text-slate-600">
        If that month's billing cycle is already open, the prorated plan fee is posted at once; otherwise when the month opens. The server calculates the fee.
      </p>
    </FormDialog>
  );
}

/** Ends the current subscription the day before and starts the new plan on the chosen date, in one step. */
export function ChangePlanDialog({ messId, subscription, plans, businessDate, onClose, onDone }: {
  messId: string;
  subscription: SubscriptionView;
  plans: BillingPlanView[];
  businessDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const others = plans.filter((p) => !p.archivedAt && p.currentVersion.id !== subscription.plan.planVersionId);
  const [versionId, setVersionId] = useState(others[0]?.currentVersion.id ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(businessDate > subscription.startsOn ? businessDate : subscription.startsOn);
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (body: { planVersionId: string; effectiveFrom: string }) => billingApi.changePlan(messId, subscription.id, body));
  return (
    <FormDialog
      title={`Change plan — ${subscription.studentName}`}
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="Change plan"
      submitDisabled={others.length === 0}
      onSubmit={() => {
        if (!isDate(effectiveFrom)) return setError("Choose the date the new plan starts");
        save.mutate({ planVersionId: versionId, effectiveFrom }, { onSuccess: () => onDone("Plan changed.") });
      }}
    >
      <p>
        Now on <span className="font-semibold text-charcoal">{subscription.plan.planName}</span> (v{subscription.plan.version}) since {formatDay(subscription.startsOn, "short")}.
      </p>
      {others.length === 0 ? <Alert tone="info">There is no other active plan to move to.</Alert> : <Select label="New plan" value={versionId} onChange={setVersionId} options={others.map(planOption)} />}
      <PlanSummary plan={others.find((p) => p.currentVersion.id === versionId)} />
      <TextInput label="New plan from" type="date" value={effectiveFrom} onChange={(v) => (setEffectiveFrom(v), setError(null))} error={error} />
      <ul className="list-disc space-y-1 pl-5 text-xs text-slate-600">
        <li>The current subscription ends the day before; fees of open months are prorated by the server.</li>
        <li>Standing portion changes (e.g. +2 roti) reset: add them again on the new plan if they still apply.</li>
        <li>Dates in a closed month are refused.</li>
      </ul>
    </FormDialog>
  );
}

/** Sets the last covered day, once. The day before the start cancels a subscription that has not started. */
export function EndSubscriptionDialog({ messId, subscription, businessDate, onClose, onDone }: {
  messId: string;
  subscription: SubscriptionView;
  businessDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [endsOn, setEndsOn] = useState(businessDate >= subscription.startsOn ? businessDate : subscription.startsOn);
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (date: string) => billingApi.endSubscription(messId, subscription.id, date));
  return (
    <FormDialog
      title={`End subscription — ${subscription.studentName}`}
      tone="danger"
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="End subscription"
      onSubmit={() => {
        if (!isDate(endsOn)) return setError("Choose the last day the plan covers");
        save.mutate(endsOn, { onSuccess: () => onDone("Subscription ended.") });
      }}
    >
      <p>
        {subscription.plan.planName} since {formatDay(subscription.startsOn, "short")}.
      </p>
      <TextInput
        label="Last day covered"
        type="date"
        value={endsOn}
        onChange={(v) => (setEndsOn(v), setError(null))}
        error={error}
        hint="Inclusive. The day before the start date cancels a subscription that has not started. It can be ended only once."
      />
      <p className="text-xs text-slate-600">Fees already posted for open months are prorated by the server. It cannot end before a meal the student has already collected.</p>
    </FormDialog>
  );
}

/** A lasting portion change from a date (e.g. +2 roti at Lunch); 0 returns to the normal portion. */
export function ItemChangeDialog({ messId, subscription, items, mealOptions, businessDate, onClose, onDone }: {
  messId: string;
  subscription: SubscriptionView;
  items: BillingItemView[];
  mealOptions: Array<{ value: string; label: string }>;
  businessDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const portions = items.filter((i) => i.kind === "PORTION" && !i.archivedAt);
  const [itemId, setItemId] = useState(portions[0]?.id ?? "");
  const item = portions.find((i) => i.id === itemId);
  const applicable = mealOptions.filter((m) => item?.currentVersion.mealTypes.some((t) => t.mealTypeId === m.value));
  const [mealTypeId, setMealTypeId] = useState(applicable[0]?.value ?? "");
  const [delta, setDelta] = useState("1");
  const [effectiveFrom, setEffectiveFrom] = useState(businessDate > subscription.startsOn ? businessDate : subscription.startsOn);
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (body: { itemVersionId: string; mealTypeId: string; quantityDelta: number; effectiveFrom: string }) =>
    billingApi.addItemChange(messId, subscription.id, body),
  );
  return (
    <FormDialog
      title={`Standing portion change — ${subscription.studentName}`}
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="Save change"
      submitDisabled={!item}
      onSubmit={() => {
        const n = Number(delta);
        if (!Number.isInteger(n) || n < -20 || n > 20) return setError("A whole number from −20 to 20");
        if (!item || !mealTypeId || !isDate(effectiveFrom)) return setError("Choose an item, a meal and a date");
        save.mutate({ itemVersionId: item.currentVersion.id, mealTypeId, quantityDelta: n, effectiveFrom }, { onSuccess: () => onDone("Portion change saved.") });
      }}
    >
      {portions.length === 0 ? <Alert tone="info">There is no active portion item. Create one in Plans &amp; items.</Alert> : null}
      <Select label="Item" value={itemId} onChange={(v) => (setItemId(v), setMealTypeId(""))} options={portions.map((i) => ({ value: i.id, label: `${i.name} — ${formatPaise(i.currentVersion.unitPricePaise)} per unit` }))} />
      <Select label="Meal" value={mealTypeId} onChange={setMealTypeId} options={[{ value: "", label: "Choose a meal" }, ...applicable]} />
      <TextInput
        label="Units per meal (more or fewer)"
        type="number"
        value={delta}
        onChange={(v) => (setDelta(v), setError(null))}
        error={error}
        hint={item?.currentVersion.reductionCreditPaise ? `Fewer units are credited at ${formatPaise(item.currentVersion.reductionCreditPaise)} each.` : "This item offers no credit for fewer units."}
      />
      <TextInput label="From" type="date" value={effectiveFrom} onChange={setEffectiveFrom} />
      <p className="text-xs text-slate-600">Charged or credited at month close, only on meals the student actually collected.</p>
    </FormDialog>
  );
}
