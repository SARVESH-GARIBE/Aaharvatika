import { createItemRequestSchema, createPlanRequestSchema, PERMISSIONS, type BillingItemView, type BillingPlanDetail } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";
import { localDate } from "../lib/id";
import { parseRupees } from "../lib/money";
import { useActiveMess } from "../mess/ActiveMess";
import { listMealTypes } from "../notify/notify.api";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, ListRow, MessChips, Pill, SectionTitle, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { useBillingMutation } from "./billing.queries";
import { Choice, FormSheet, rupees, useProblem } from "./form";
import * as api from "./setup.api";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const daysText = (d: number[]) => (d.length === 7 ? "every day" : d.map((n) => DAYS[n - 1]).join(", "));
const useMealTypes = (messId: string) => useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listMealTypes(messId, signal) });
const Failed = ({ error, retry }: { error: unknown; retry: () => void }) => <ErrorState title="Could not load" message={describeError(error).message} requestId={describeError(error).requestId} onRetry={retry} />;

export function PlansScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const messId = active.messId;
  const router = useRouter();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const plans = useQuery({ queryKey: ["mess", messId, "billing", "plans", archived], queryFn: ({ signal }) => api.listPlans(messId, archived ? "include" : "exclude", signal) });
  return (
    <Page>
      <MessChips messes={messes} activeId={messId} onPick={setActiveId} />
      {can(active.role, PERMISSIONS.BILLING_MANAGE) ? <Button label="New plan" onPress={() => setCreating(true)} /> : null}
      <Button label="Items" variant="secondary" onPress={() => router.push("/billing/items")} />
      <ChipRow>
        <Chip label="Show archived" on={archived} onPress={() => setArchived(!archived)} />
      </ChipRow>
      {plans.isPending ? <Splash /> : null}
      {plans.isError && !plans.data ? <Failed error={plans.error} retry={() => void plans.refetch()} /> : null}
      {plans.data && plans.data.plans.length === 0 ? <EmptyState text="No plans yet." /> : null}
      {plans.data?.plans.map((p) => (
        <ListRow
          key={p.id}
          title={`${p.name}${p.archivedAt ? " (archived)" : ""}`}
          subtitle={`${formatPaise(p.currentVersion.pricePaise)} a month · ${p.currentSubscriptions} subscriber(s)`}
          accessibilityLabel={`Open plan ${p.name}`}
          onPress={() => router.push({ pathname: "/billing/plan/[planId]", params: { planId: p.id } })}
        />
      ))}
      {creating ? <PlanSheet messId={messId} onClose={() => setCreating(false)} /> : null}
    </Page>
  );
}

/** Create a plan, or (with `plan`) a new price version of it. The server checks the rates fit the price every month. */
function PlanSheet({ messId, plan, onClose }: { messId: string; plan?: BillingPlanDetail; onClose: () => void }) {
  const types = useMealTypes(messId);
  const [name, setName] = useState(plan?.name ?? "");
  const [price, setPrice] = useState(plan ? rupees(plan.currentVersion.pricePaise) : "");
  const [edits, setEdits] = useState<Record<string, { included: boolean; rate: string; weekdays: number[] }>>({});
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, async (body: { name: string; pricePaise: number; meals: { mealTypeId: string; ratePaise: number; weekdays: number[] }[] }) =>
    plan ? api.createPlanVersion(messId, plan.id, { expectedVersion: plan.currentVersion.version, pricePaise: body.pricePaise, meals: body.meals }) : api.createPlan(messId, body),
  );
  const rows = (types.data?.items ?? [])
    .filter((t) => !t.archived)
    .map((t) => {
      const current = plan?.currentVersion.meals.find((m) => m.mealTypeId === t.id);
      return { id: t.id, name: t.name, ...(edits[t.id] ?? { included: Boolean(current), rate: current ? rupees(current.ratePaise) : "", weekdays: current?.weekdays ?? [1, 2, 3, 4, 5, 6, 7] }) };
    });
  const update = (r: (typeof rows)[number], patch: Partial<{ included: boolean; rate: string; weekdays: number[] }>) => setEdits((e) => ({ ...e, [r.id]: { included: r.included, rate: r.rate, weekdays: r.weekdays, ...patch } }));

  function submit() {
    const pricePaise = parseRupees(price);
    const chosen = rows.filter((r) => r.included);
    const bad = chosen.find((r) => parseRupees(r.rate) === null);
    const parsed = createPlanRequestSchema.safeParse({ name, pricePaise: pricePaise ?? -1, meals: chosen.map((r) => ({ mealTypeId: r.id, ratePaise: parseRupees(r.rate) ?? -1, weekdays: r.weekdays })) });
    const wrong =
      pricePaise === null ? "Enter the monthly price in rupees" : chosen.length === 0 ? "Choose at least one meal" : bad ? `Enter the per-meal rate for ${bad.name}` : chosen.some((r) => r.weekdays.length === 0) ? "Each meal needs at least one weekday" : parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the values");
    setProblem(wrong);
    if (!wrong && parsed.success) save.mutate(parsed.data, { onSuccess: onClose });
  }

  return (
    <FormSheet title={plan ? `New price for ${plan.name}` : "New plan"} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit={plan ? "Save new version" : "Create plan"} onSubmit={submit}>
      {plan ? <Body tone="muted">{`Existing subscriptions keep version ${plan.currentVersion.version}.`}</Body> : <Field label="Plan name" value={name} onChangeText={setName} />}
      <Field label="Monthly price (₹)" keyboardType="decimal-pad" value={price} onChangeText={setPrice} />
      <SectionTitle>Meals in this plan</SectionTitle>
      {rows.map((r) => (
        <Card key={r.id} label={r.name}>
          <ChipRow>
            <Chip label={`Include ${r.name}`} on={r.included} onPress={() => update(r, { included: !r.included })} />
          </ChipRow>
          {r.included ? (
            <>
              <Field label={`${r.name} rate per meal (₹)`} keyboardType="decimal-pad" value={r.rate} onChangeText={(rate) => update(r, { rate })} />
              <ChipRow>
                {DAYS.map((d, k) => (
                  <Chip key={d} label={d} accessibilityLabel={`${r.name} ${d}`} on={r.weekdays.includes(k + 1)} onPress={() => update(r, { weekdays: r.weekdays.includes(k + 1) ? r.weekdays.filter((x) => x !== k + 1) : [...r.weekdays, k + 1].sort() })} />
                ))}
              </ChipRow>
            </>
          ) : null}
        </Card>
      ))}
    </FormSheet>
  );
}

export function PlanDetailScreen() {
  const { planId = "" } = useLocalSearchParams<{ planId: string }>();
  const { active } = useActiveMess();
  const messId = active.messId;
  const [editing, setEditing] = useState(false);
  const [month, setMonth] = useState(localDate().slice(0, 7));
  const plan = useQuery({ queryKey: ["mess", messId, "billing", "plan", planId], queryFn: ({ signal }) => api.getPlan(messId, planId, signal) });
  const version = plan.data?.currentVersion.version;
  const breakdown = useQuery({ queryKey: ["mess", messId, "billing", "breakdown", planId, version, month], queryFn: ({ signal }) => api.getPlanBreakdown(messId, planId, version!, month, signal), enabled: version !== undefined && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) });
  const archive = useBillingMutation(messId, (archived: boolean) => api.setPlanArchived(messId, planId, archived));
  if (plan.isPending) return <Splash />;
  if (!plan.data) return <Failed error={plan.error} retry={() => void plan.refetch()} />;
  const p = plan.data;
  return (
    <Page>
      <Card title={p.name}>
        <Body>{`${formatPaise(p.currentVersion.pricePaise)} a month · ${p.currentSubscriptions} current subscriber(s)`}</Body>
        {p.archivedAt ? <Pill text="Archived" tone="neutral" /> : null}
      </Card>
      {can(active.role, PERMISSIONS.BILLING_MANAGE) ? (
        <>
          {!p.archivedAt ? <Button label="New price" onPress={() => setEditing(true)} /> : null}
          <Button label={p.archivedAt ? "Restore plan" : "Archive plan"} variant="secondary" busy={archive.isPending} onPress={() => archive.mutate(!p.archivedAt)} />
        </>
      ) : null}
      {archive.isError ? <Body tone="error">{describeError(archive.error).message}</Body> : null}
      <Card title="Fee in a month">
        <Field label="Month" hint="YYYY-MM" value={month} onChangeText={setMonth} />
        {breakdown.data ? <Body>{`${breakdown.data.scheduledMeals} meals · meal part ${formatPaise(breakdown.data.mealPartPaise)} · fixed part ${formatPaise(breakdown.data.fixedPartPaise)} · fee ${formatPaise(breakdown.data.pricePaise)}`}</Body> : null}
        {breakdown.isError ? <Body tone="error">{describeError(breakdown.error).message}</Body> : null}
      </Card>
      <SectionTitle>Versions</SectionTitle>
      {p.versions.map((v) => (
        <Card key={v.id} title={`Version ${v.version} · ${formatPaise(v.pricePaise)}${v.id === p.currentVersion.id ? " (current)" : ""}`}>
          {v.meals.map((m) => (
            <Body key={m.mealTypeId} tone="muted">{`${m.mealName}: ${formatPaise(m.ratePaise)} per meal · ${daysText(m.weekdays)}`}</Body>
          ))}
        </Card>
      ))}
      {editing ? <PlanSheet messId={messId} plan={p} onClose={() => setEditing(false)} /> : null}
    </Page>
  );
}

export function ItemsScreen() {
  const { active } = useActiveMess();
  const messId = active.messId;
  const mayManage = can(active.role, PERMISSIONS.BILLING_MANAGE);
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<BillingItemView | "new" | null>(null);
  const items = useQuery({ queryKey: ["mess", messId, "billing", "items", archived], queryFn: ({ signal }) => api.listItems(messId, archived ? "include" : "exclude", signal) });
  const archive = useBillingMutation(messId, (v: { id: string; archived: boolean }) => api.setItemArchived(messId, v.id, v.archived));
  return (
    <Page>
      {mayManage ? <Button label="New item" onPress={() => setEditing("new")} /> : null}
      <ChipRow>
        <Chip label="Show archived" on={archived} onPress={() => setArchived(!archived)} />
      </ChipRow>
      {archive.isError ? <Body tone="error">{describeError(archive.error).message}</Body> : null}
      {items.isPending ? <Splash /> : null}
      {items.isError && !items.data ? <Failed error={items.error} retry={() => void items.refetch()} /> : null}
      {items.data && items.data.items.length === 0 ? <EmptyState text="No items yet." /> : null}
      {items.data?.items.map((i) => (
        <Card key={i.id} title={i.name}>
          <Pill text={i.kind === "PORTION" ? "Portion" : "Meal"} tone="info" />
          <Body>{`${formatPaise(i.currentVersion.unitPricePaise)} per unit${i.currentVersion.reductionCreditPaise !== null ? ` · credit ${formatPaise(i.currentVersion.reductionCreditPaise)} per unit less` : ""}`}</Body>
          <Body tone="muted">{i.currentVersion.mealTypes.map((m) => m.mealName).join(", ")}</Body>
          {mayManage && !i.archivedAt ? <Button label="New price" variant="secondary" onPress={() => setEditing(i)} /> : null}
          {mayManage ? (
            <Button
              label={i.archivedAt ? "Restore" : "Archive"}
              variant="secondary"
              onPress={() => Alert.alert(`${i.archivedAt ? "Restore" : "Archive"} ${i.name}?`, "", [{ text: "Cancel", style: "cancel" }, { text: "Yes", onPress: () => archive.mutate({ id: i.id, archived: !i.archivedAt }) }])}
            />
          ) : null}
        </Card>
      ))}
      {editing ? <ItemSheet messId={messId} item={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </Page>
  );
}

function ItemSheet({ messId, item, onClose }: { messId: string; item: BillingItemView | undefined; onClose: () => void }) {
  const types = useMealTypes(messId);
  const [name, setName] = useState(item?.name ?? "");
  const [kind, setKind] = useState<"PORTION" | "MEAL">(item?.kind ?? "PORTION");
  const [price, setPrice] = useState(item ? rupees(item.currentVersion.unitPricePaise) : "");
  const [credit, setCredit] = useState(item?.currentVersion.reductionCreditPaise ? rupees(item.currentVersion.reductionCreditPaise) : "");
  const [meals, setMeals] = useState<string[]>(item?.currentVersion.mealTypes.map((m) => m.mealTypeId) ?? []);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, async (body: { name: string; kind: "PORTION" | "MEAL"; unitPricePaise: number; reductionCreditPaise: number | null; mealTypeIds: string[] }) =>
    item ? api.createItemVersion(messId, item.id, { expectedVersion: item.currentVersion.version, unitPricePaise: body.unitPricePaise, reductionCreditPaise: body.reductionCreditPaise, mealTypeIds: body.mealTypeIds }) : api.createItem(messId, body),
  );
  function submit() {
    const unit = parseRupees(price);
    const reduction = kind === "PORTION" && credit.trim() ? parseRupees(credit) : null;
    const parsed = createItemRequestSchema.safeParse({ name, kind, unitPricePaise: unit ?? -1, reductionCreditPaise: reduction, mealTypeIds: meals });
    const wrong = unit === null ? "Enter the price per unit in rupees" : kind === "PORTION" && credit.trim() && reduction === null ? "Enter the credit in rupees, or leave it empty" : meals.length === 0 ? "Choose at least one meal" : parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the values");
    setProblem(wrong);
    if (!wrong && parsed.success) save.mutate(parsed.data, { onSuccess: onClose });
  }
  return (
    <FormSheet title={item ? `New price for ${item.name}` : "New item"} onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit={item ? "Save new version" : "Create item"} onSubmit={submit}>
      {item ? (
        <Body tone="muted">Existing standing changes keep their price; new ones use this version.</Body>
      ) : (
        <>
          <Field label="Name" value={name} onChangeText={setName} />
          <Choice label="Kind" value={kind} onChange={setKind} options={[{ value: "PORTION", label: "Portion (extra units)" }, { value: "MEAL", label: "Whole meal" }]} />
        </>
      )}
      <Field label="Price per unit (₹)" keyboardType="decimal-pad" value={price} onChangeText={setPrice} />
      {kind === "PORTION" ? <Field label="Credit per unit taken less (₹, optional)" keyboardType="decimal-pad" value={credit} onChangeText={setCredit} /> : null}
      <SectionTitle>Applies to</SectionTitle>
      <ChipRow>
        {types.data?.items.filter((t) => !t.archived).map((t) => (
          <Chip key={t.id} label={t.name} on={meals.includes(t.id)} onPress={() => setMeals(meals.includes(t.id) ? meals.filter((x) => x !== t.id) : [...meals, t.id])} />
        ))}
      </ChipRow>
    </FormSheet>
  );
}
