import {
  billingPolicyRequestSchema,
  createItemRequestSchema,
  createPlanRequestSchema,
  type BillingItemView,
  type BillingPlanDetail,
  type BillingPolicyView,
  type PlanVersionView,
} from "@aaharvatika/shared";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../../../components/ui/Alert";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { inputClass, labelClass, linkClass } from "../../../components/ui/styles";
import { useToast } from "../../../components/ui/Toast";
import * as billingApi from "../../../features/billing/billing.api";
import { useBillingMutation, useItems, usePlan, usePlanBreakdown, usePlans, usePolicy } from "../../../features/billing/billing.queries";
import { formatBps, formatPaise, paiseToInput, parseRupees } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { BillingGate, ErrorNote, Failed, Field, FormDialog, Section, Select, TextInput, WEEKDAY_NAMES, formatDay, formatMonth, weekdaysLabel } from "../../../features/billing/ui";
import { useAllMealTypes } from "../../../features/publishing/publishing.queries";

type MealRow = { mealTypeId: string; name: string; included: boolean; rate: string; weekdays: number[] };

// ── Plans ──────────────────────────────────────────────────────────────────────────────────────────────

export function PlansPage() {
  return <BillingGate allowPending>{({ messId, mayManage }) => <Plans messId={messId} mayManage={mayManage} />}</BillingGate>;
}

function Plans({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const [archived, setArchived] = useState<"exclude" | "include">("exclude");
  const plans = usePlans(messId, archived);
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Billing"
        title="Plans & items"
        description="A plan has a monthly price and, per meal, a rate (the base of skip and closure credits) and its weekdays. Prices are versioned: existing subscriptions keep the version they joined."
        actions={
          <>
            <Link to={billingPaths.items(messId)} className={linkClass}>
              Items →
            </Link>
            {mayManage ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New plan
              </Button>
            ) : null}
          </>
        }
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={archived === "include"} onChange={(e) => setArchived(e.target.checked ? "include" : "exclude")} />
        Show archived plans
      </label>
      {plans.isPending ? (
        <ListSkeleton label="Loading plans…" rows={3} />
      ) : plans.isError ? (
        <Failed title="Could not load plans" error={plans.error} retry={() => void plans.refetch()} />
      ) : plans.data.plans.length === 0 ? (
        <EmptyState title="No plans yet">Create a plan, for example “Lunch and dinner, every day”.</EmptyState>
      ) : (
        <ul aria-label="Plans" className="grid gap-3 md:grid-cols-2">
          {plans.data.plans.map((p) => (
            <li key={p.id} className="rounded-lg border border-line bg-white p-4 shadow-card">
              <div className="flex flex-wrap items-center gap-2">
                <Link to={billingPaths.plan(messId, p.id)} className={`${linkClass} text-base`}>
                  {p.name}
                </Link>
                {p.archivedAt ? <Badge tone="neutral">Archived</Badge> : null}
              </div>
              <p className="mt-1 text-sm">
                <span className="font-semibold">{formatPaise(p.currentVersion.pricePaise)}</span> a month · v{p.currentVersion.version} · {p.currentSubscriptions} current subscriber{p.currentSubscriptions === 1 ? "" : "s"}
              </p>
              <VersionMeals version={p.currentVersion} />
            </li>
          ))}
        </ul>
      )}
      {creating ? (
        <PlanFormDialog
          messId={messId}
          onClose={() => setCreating(false)}
          onDone={(m) => {
            setCreating(false);
            toast.show("success", m);
          }}
        />
      ) : null}
    </div>
  );
}

function VersionMeals({ version }: { version: PlanVersionView }) {
  return (
    <ul className="mt-2 space-y-0.5 text-xs text-slate-700">
      {version.meals.map((m) => (
        <li key={m.mealTypeId}>
          {m.mealName}: {formatPaise(m.ratePaise)} per meal · {weekdaysLabel(m.weekdays)}
        </li>
      ))}
    </ul>
  );
}

/** Create a plan, or (with `plan`) a new price version of it. The server checks the rates fit the price every month. */
function PlanFormDialog({ messId, plan, onClose, onDone }: { messId: string; plan?: BillingPlanDetail; onClose: () => void; onDone: (message: string) => void }) {
  const types = useAllMealTypes(messId);
  const [name, setName] = useState(plan?.name ?? "");
  const [price, setPrice] = useState(plan ? paiseToInput(plan.currentVersion.pricePaise) : "");
  const [rows, setRows] = useState<MealRow[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const create = useBillingMutation(messId, (body: Parameters<typeof billingApi.createPlan>[1]) => billingApi.createPlan(messId, body));
  const version = useBillingMutation(messId, (body: Parameters<typeof billingApi.createPlanVersion>[2]) => billingApi.createPlanVersion(messId, plan?.id ?? "", body));
  const meals: MealRow[] =
    rows ??
    (types.data?.items ?? [])
      .filter((t) => !t.archived)
      .map((t) => {
        const current = plan?.currentVersion.meals.find((m) => m.mealTypeId === t.id);
        return { mealTypeId: t.id, name: t.name, included: Boolean(current), rate: current ? paiseToInput(current.ratePaise) : "", weekdays: current?.weekdays ?? [1, 2, 3, 4, 5, 6, 7] };
      });
  const update = (i: number, patch: Partial<MealRow>) => setRows(meals.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const save = plan ? version : create;

  function submit() {
    const pricePaise = parseRupees(price);
    const chosen = meals.filter((m) => m.included);
    const badRate = chosen.find((m) => parseRupees(m.rate) === null);
    const body = { name, pricePaise: pricePaise ?? -1, meals: chosen.map((m) => ({ mealTypeId: m.mealTypeId, ratePaise: parseRupees(m.rate) ?? -1, weekdays: m.weekdays })) };
    const r = createPlanRequestSchema.safeParse(body);
    const next: Record<string, string | null> = {
      name: plan ? null : (r.error?.issues.find((i) => i.path[0] === "name")?.message ?? null),
      price: pricePaise === null ? "Enter the monthly price in rupees" : null,
      meals: chosen.length === 0 ? "Choose at least one meal" : badRate ? `Enter the per-meal rate for ${badRate.name}` : chosen.some((m) => m.weekdays.length === 0) ? "Each meal needs at least one weekday" : null,
    };
    setErrors(next);
    if (Object.values(next).some(Boolean) || !r.success) return;
    if (plan) {
      version.mutate({ expectedVersion: plan.currentVersion.version, pricePaise: r.data.pricePaise, meals: r.data.meals }, { onSuccess: (d) => onDone(`New price saved: version ${d.currentVersion.version}.`) });
    } else {
      create.mutate(r.data, { onSuccess: (d) => onDone(`Plan “${d.name}” created.`) });
    }
  }

  return (
    <FormDialog title={plan ? `New price for “${plan.name}”` : "New plan"} onClose={onClose} pending={save.isPending} error={save.error} submitLabel={plan ? "Save new version" : "Create plan"} onSubmit={submit}>
      {types.isPending ? <ListSkeleton label="Loading meals…" rows={1} /> : null}
      {types.isError ? <Failed title="Could not load meals" error={types.error} /> : null}
      {plan ? <p>Existing subscriptions keep version {plan.currentVersion.version}; new subscriptions and plan changes use the new one.</p> : <TextInput label="Plan name" value={name} onChange={setName} error={errors["name"]} />}
      <TextInput label="Monthly price (₹)" inputMode="decimal" value={price} onChange={setPrice} error={errors["price"]} />
      <fieldset className="space-y-3">
        <legend className={labelClass}>Meals in this plan</legend>
        {meals.map((m, i) => (
          <div key={m.mealTypeId} className="rounded-md border border-line p-3">
            <label className="flex items-center gap-2 font-medium text-charcoal">
              <input type="checkbox" checked={m.included} onChange={(e) => update(i, { included: e.target.checked })} />
              {m.name}
            </label>
            {m.included ? (
              <div className="mt-2 space-y-2">
                <label className="block text-xs">
                  Rate per meal (₹)
                  <input aria-label={`${m.name} rate per meal (₹)`} inputMode="decimal" value={m.rate} onChange={(e) => update(i, { rate: e.target.value })} className={`${inputClass} mt-1`} />
                </label>
                <div className="flex flex-wrap gap-2" role="group" aria-label={`${m.name} weekdays`}>
                  {WEEKDAY_NAMES.map((d, k) => (
                    <label key={d} className="flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={m.weekdays.includes(k + 1)}
                        onChange={(e) => update(i, { weekdays: e.target.checked ? [...m.weekdays, k + 1].sort() : m.weekdays.filter((x) => x !== k + 1) })}
                      />
                      {d}
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ))}
        {errors["meals"] ? <p className="text-sm text-red-700">{errors["meals"]}</p> : null}
      </fieldset>
      <p className="text-xs text-slate-600">The server refuses rates that add up to more than the price in any month.</p>
    </FormDialog>
  );
}

export function PlanDetailPage() {
  const { planId = "" } = useParams();
  return <BillingGate allowPending>{({ messId, mayManage }) => <PlanDetail key={planId} messId={messId} planId={planId} mayManage={mayManage} />}</BillingGate>;
}

function PlanDetail({ messId, planId, mayManage }: { messId: string; planId: string; mayManage: boolean }) {
  const plan = usePlan(messId, planId);
  const policy = usePolicy(messId);
  const [editing, setEditing] = useState(false);
  const archive = useBillingMutation(messId, (archived: boolean) => billingApi.setPlanArchived(messId, planId, archived));
  const toast = useToast();
  const [month, setMonth] = useState("");
  const thisMonth = policy.data?.businessDate.slice(0, 7) ?? "";
  const shownMonth = month || thisMonth;
  const breakdown = usePlanBreakdown(messId, planId, plan.data?.currentVersion.version ?? 1, shownMonth, Boolean(plan.data && shownMonth));
  if (plan.isPending) return <ListSkeleton label="Loading the plan…" rows={3} />;
  if (plan.isError) return <Failed title="Could not load this plan" error={plan.error} retry={() => void plan.refetch()} />;
  const p = plan.data;
  return (
    <div className="space-y-5">
      <nav aria-label="Billing" className="text-sm">
        <Link to={billingPaths.plans(messId)} className={linkClass}>
          ← Plans & items
        </Link>
      </nav>
      <PageHeader
        eyebrow="Plan"
        title={
          <span className="flex flex-wrap items-center gap-3">
            {p.name} {p.archivedAt ? <Badge tone="neutral">Archived</Badge> : null}
          </span>
        }
        description={`${formatPaise(p.currentVersion.pricePaise)} a month · ${p.currentSubscriptions} current subscriber(s)`}
        actions={
          mayManage ? (
            <>
              {!p.archivedAt ? (
                <Button variant="primary" size="sm" onClick={() => setEditing(true)}>
                  New price…
                </Button>
              ) : null}
              <Button
                size="sm"
                loading={archive.isPending}
                onClick={() => archive.mutate(!p.archivedAt, { onSuccess: (d) => toast.show("success", d.archivedAt ? "Plan archived: it takes no new subscriptions." : "Plan restored.") })}
              >
                {p.archivedAt ? "Restore" : "Archive"}
              </Button>
            </>
          ) : null
        }
      />
      <ErrorNote error={archive.error} />
      <Section title={`Fee in ${shownMonth ? formatMonth(shownMonth) : "a month"}`}>
        <label className="mb-3 block max-w-xs text-sm">
          Month
          <input type="month" value={shownMonth} onChange={(e) => setMonth(e.target.value)} className={`${inputClass} mt-1`} />
        </label>
        {breakdown.isPending ? (
          <ListSkeleton label="Loading the breakdown…" rows={1} />
        ) : breakdown.isError ? (
          <Failed title="Could not load the breakdown" error={breakdown.error} />
        ) : (
          <dl className="grid gap-3 text-sm sm:grid-cols-4">
            <Field label="Scheduled meals">{breakdown.data.scheduledMeals}</Field>
            <Field label="Meal part">{formatPaise(breakdown.data.mealPartPaise)}</Field>
            <Field label="Fixed part">{formatPaise(breakdown.data.fixedPartPaise)}</Field>
            <Field label="Monthly fee">{formatPaise(breakdown.data.pricePaise)}</Field>
          </dl>
        )}
        <p className="mt-2 text-xs text-slate-600">Calculated by the server. Partial months are prorated by covered meals when a cycle opens.</p>
      </Section>
      <Section title="Versions">
        <ul className="divide-y divide-line text-sm">
          {p.versions.map((v) => (
            <li key={v.id} className="py-2.5">
              <p className="font-medium">
                Version {v.version} · {formatPaise(v.pricePaise)} a month {v.id === p.currentVersion.id ? <Badge tone="brand">Current</Badge> : null}
              </p>
              <p className="text-xs text-slate-600">Created {new Date(v.createdAt).toLocaleDateString("en-IN")} · largest meal part in any month {formatPaise(v.maxMealPartPaise)}</p>
              <VersionMeals version={v} />
            </li>
          ))}
        </ul>
      </Section>
      {editing ? (
        <PlanFormDialog
          messId={messId}
          plan={p}
          onClose={() => setEditing(false)}
          onDone={(m) => {
            setEditing(false);
            toast.show("success", m);
          }}
        />
      ) : null}
    </div>
  );
}

// ── Items ──────────────────────────────────────────────────────────────────────────────────────────────

export function ItemsPage() {
  return <BillingGate allowPending>{({ messId, mayManage }) => <Items messId={messId} mayManage={mayManage} />}</BillingGate>;
}

function Items({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const [archived, setArchived] = useState<"exclude" | "include">("exclude");
  const items = useItems(messId, archived);
  const [editing, setEditing] = useState<BillingItemView | "new" | null>(null);
  const archive = useBillingMutation(messId, (v: { id: string; archived: boolean }) => billingApi.setItemArchived(messId, v.id, v.archived));
  const toast = useToast();
  return (
    <div className="space-y-5">
      <nav aria-label="Billing" className="text-sm">
        <Link to={billingPaths.plans(messId)} className={linkClass}>
          ← Plans
        </Link>
      </nav>
      <PageHeader
        eyebrow="Billing"
        title="Items"
        description="Portion items (e.g. roti) are charged per extra unit and may credit fewer units. Meal items price extra and guest meals."
        actions={
          mayManage ? (
            <Button variant="primary" onClick={() => setEditing("new")}>
              New item
            </Button>
          ) : null
        }
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={archived === "include"} onChange={(e) => setArchived(e.target.checked ? "include" : "exclude")} />
        Show archived items
      </label>
      <ErrorNote error={archive.error} />
      {items.isPending ? (
        <ListSkeleton label="Loading items…" rows={3} />
      ) : items.isError ? (
        <Failed title="Could not load items" error={items.error} retry={() => void items.refetch()} />
      ) : items.data.items.length === 0 ? (
        <EmptyState title="No items yet">Create one, for example “Roti” (portion) or “Guest thali” (meal).</EmptyState>
      ) : (
        <ul aria-label="Items" className="divide-y divide-line rounded-lg border border-line bg-white shadow-card">
          {items.data.items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
              <span className="font-semibold">{i.name}</span>
              <Badge tone="info">{i.kind === "PORTION" ? "Portion" : "Meal"}</Badge>
              {i.archivedAt ? <Badge tone="neutral">Archived</Badge> : null}
              <span>
                {formatPaise(i.currentVersion.unitPricePaise)} per unit
                {i.currentVersion.reductionCreditPaise !== null ? ` · credit ${formatPaise(i.currentVersion.reductionCreditPaise)} per unit less` : ""}
              </span>
              <span className="text-xs text-slate-600">{i.currentVersion.mealTypes.map((m) => m.mealName).join(", ")}</span>
              {mayManage ? (
                <span className="ml-auto flex gap-2">
                  {!i.archivedAt ? (
                    <Button size="xs" onClick={() => setEditing(i)}>
                      New price…
                    </Button>
                  ) : null}
                  <Button size="xs" variant="ghost" onClick={() => archive.mutate({ id: i.id, archived: !i.archivedAt }, { onSuccess: () => toast.show("success", i.archivedAt ? "Item restored." : "Item archived.") })}>
                    {i.archivedAt ? "Restore" : "Archive"}
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <ItemFormDialog
          messId={messId}
          item={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={(m) => {
            setEditing(null);
            toast.show("success", m);
          }}
        />
      ) : null}
    </div>
  );
}

function ItemFormDialog({ messId, item, onClose, onDone }: { messId: string; item?: BillingItemView | undefined; onClose: () => void; onDone: (message: string) => void }) {
  const types = useAllMealTypes(messId);
  const [name, setName] = useState(item?.name ?? "");
  const [kind, setKind] = useState<"PORTION" | "MEAL">(item?.kind ?? "PORTION");
  const [price, setPrice] = useState(item ? paiseToInput(item.currentVersion.unitPricePaise) : "");
  const [credit, setCredit] = useState(item?.currentVersion.reductionCreditPaise ? paiseToInput(item.currentVersion.reductionCreditPaise) : "");
  const [meals, setMeals] = useState<string[]>(item?.currentVersion.mealTypes.map((m) => m.mealTypeId) ?? []);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const create = useBillingMutation(messId, (body: Parameters<typeof billingApi.createItem>[1]) => billingApi.createItem(messId, body));
  const version = useBillingMutation(messId, (body: Parameters<typeof billingApi.createItemVersion>[2]) => billingApi.createItemVersion(messId, item?.id ?? "", body));
  const save = item ? version : create;
  return (
    <FormDialog
      title={item ? `New price for “${item.name}”` : "New item"}
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel={item ? "Save new version" : "Create item"}
      onSubmit={() => {
        const unit = parseRupees(price);
        const reduction = kind === "PORTION" && credit.trim() ? parseRupees(credit) : null;
        const r = createItemRequestSchema.safeParse({ name, kind, unitPricePaise: unit ?? -1, reductionCreditPaise: reduction, mealTypeIds: meals });
        const next = {
          name: item ? null : (r.error?.issues.find((i) => i.path[0] === "name")?.message ?? null),
          price: unit === null ? "Enter the price per unit in rupees" : null,
          credit: kind === "PORTION" && credit.trim() && reduction === null ? "Enter the credit in rupees, or leave it empty" : null,
          meals: meals.length === 0 ? "Choose at least one meal" : null,
        };
        setErrors(next);
        if (Object.values(next).some(Boolean) || !r.success) return;
        if (item) version.mutate({ expectedVersion: item.currentVersion.version, unitPricePaise: r.data.unitPricePaise, reductionCreditPaise: r.data.reductionCreditPaise, mealTypeIds: r.data.mealTypeIds }, { onSuccess: () => onDone("New item price saved.") });
        else create.mutate(r.data, { onSuccess: (d) => onDone(`Item “${d.name}” created.`) });
      }}
    >
      {!item ? (
        <>
          <TextInput label="Name" value={name} onChange={setName} error={errors["name"]} />
          <Select
            label="Kind"
            value={kind}
            onChange={(v) => setKind(v as "PORTION" | "MEAL")}
            options={[
              { value: "PORTION", label: "Portion — extra units of a meal (e.g. roti)" },
              { value: "MEAL", label: "Meal — a whole extra or guest meal" },
            ]}
          />
        </>
      ) : (
        <p>Existing standing changes and recorded adjustments keep their price; new ones use this version.</p>
      )}
      <TextInput label="Price per unit (₹)" inputMode="decimal" value={price} onChange={setPrice} error={errors["price"]} />
      {kind === "PORTION" ? <TextInput label="Credit per unit taken less (₹, optional)" inputMode="decimal" value={credit} onChange={setCredit} error={errors["credit"]} hint="Leave empty if fewer units earn no credit." /> : null}
      <fieldset>
        <legend className={labelClass}>Applies to</legend>
        <div className="flex flex-wrap gap-3">
          {(types.data?.items ?? [])
            .filter((t) => !t.archived)
            .map((t) => (
              <label key={t.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={meals.includes(t.id)} onChange={(e) => setMeals(e.target.checked ? [...meals, t.id] : meals.filter((m) => m !== t.id))} />
                {t.name}
              </label>
            ))}
        </div>
        {errors["meals"] ? <p className="mt-1 text-sm text-red-700">{errors["meals"]}</p> : null}
      </fieldset>
    </FormDialog>
  );
}

// ── Policy ─────────────────────────────────────────────────────────────────────────────────────────────

export function PolicyPage() {
  return <BillingGate allowPending>{({ messId, mayManage }) => <Policy messId={messId} mayManage={mayManage} />}</BillingGate>;
}

const nextMonthFirst = (date: string) => {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
};

function Policy({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const policy = usePolicy(messId);
  const [editing, setEditing] = useState(false);
  const toast = useToast();
  if (policy.isPending) return <ListSkeleton label="Loading the billing policy…" rows={2} />;
  if (policy.isError) return <Failed title="Could not load the billing policy" error={policy.error} retry={() => void policy.refetch()} />;
  const p = policy.data;
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Billing"
        title="Billing policy"
        description="The rules billing follows. A new policy takes effect from the 1st of a month whose billing cycle has not opened; open months keep the policy they opened with."
        actions={
          mayManage ? (
            <Button variant="primary" onClick={() => setEditing(true)}>
              New policy…
            </Button>
          ) : null
        }
      />
      {p.current ? (
        <Section title="In effect today">
          <PolicyFields policy={p.current} />
        </Section>
      ) : (
        <Alert tone="info" title="Billing is not enabled yet">
          Without a policy, meal passes follow the earlier rule and no billing month can be opened.
        </Alert>
      )}
      {p.upcoming.length > 0 ? (
        <Section title="Upcoming">
          <div className="space-y-4">
            {p.upcoming.map((u) => (
              <div key={u.id}>
                <p className="mb-1 text-sm font-semibold">From {formatDay(u.effectiveFrom)}</p>
                <PolicyFields policy={u} />
              </div>
            ))}
          </div>
        </Section>
      ) : null}
      {p.history.length > 0 ? (
        <Section title="History">
          <ul className="divide-y divide-line text-sm">
            {p.history.map((h) => (
              <li key={h.id} className="py-2">
                From {formatDay(h.effectiveFrom, "short")} · skip credit {formatBps(h.skipCreditBps)} · closure credit {formatBps(h.closureCreditBps)} · cutoff {h.skipCutoffMinutes} min · by {h.createdByName}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {editing ? (
        <PolicyFormDialog
          messId={messId}
          defaults={p.current ?? { ...p.defaults }}
          firstMonth={p.current ? nextMonthFirst(p.businessDate) : `${p.businessDate.slice(0, 7)}-01`}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            toast.show("success", "Policy saved.");
          }}
        />
      ) : null}
    </div>
  );
}

function PolicyFields({ policy }: { policy: BillingPolicyView }) {
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Skip credit">{formatBps(policy.skipCreditBps)} of the meal rate</Field>
      <Field label="Closure credit">{formatBps(policy.closureCreditBps)} of the meal rate</Field>
      <Field label="Skip cutoff">{policy.skipCutoffMinutes} minutes before service</Field>
      <Field label="Uncovered collections">{policy.uncoveredCollections === "FLAG" ? "Listed for review" : "Ignored"}</Field>
    </dl>
  );
}

function PolicyFormDialog({
  messId,
  defaults,
  firstMonth,
  onClose,
  onDone,
}: {
  messId: string;
  defaults: { skipCreditBps: number; closureCreditBps: number; skipCutoffMinutes: number; uncoveredCollections: "IGNORE" | "FLAG" };
  firstMonth: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [effectiveFrom, setEffectiveFrom] = useState(firstMonth.slice(0, 7));
  const [skip, setSkip] = useState(String(defaults.skipCreditBps / 100));
  const [closure, setClosure] = useState(String(defaults.closureCreditBps / 100));
  const [cutoff, setCutoff] = useState(String(defaults.skipCutoffMinutes));
  const [uncovered, setUncovered] = useState<"IGNORE" | "FLAG">(defaults.uncoveredCollections);
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (body: Parameters<typeof billingApi.setPolicy>[1]) => billingApi.setPolicy(messId, body));
  const pct = (v: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v) * 100) : NaN);
  return (
    <FormDialog
      title="New billing policy"
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="Save policy"
      onSubmit={() => {
        const r = billingPolicyRequestSchema.safeParse({
          effectiveFrom: `${effectiveFrom}-01`,
          skipCreditBps: pct(skip),
          closureCreditBps: pct(closure),
          skipCutoffMinutes: Number(cutoff),
          uncoveredCollections: uncovered,
          feeTiming: "PREPAID",
        });
        if (!r.success) return setError("Percentages are 0–100, the cutoff 0–1440 minutes, and the month a real month.");
        save.mutate(r.data, { onSuccess: onDone });
      }}
    >
      <TextInput label="Takes effect from (month)" type="month" value={effectiveFrom} onChange={setEffectiveFrom} hint="From the 1st of this month. Months whose cycle is already open keep their policy." />
      <TextInput label="Skip credit (% of the meal rate)" inputMode="decimal" value={skip} onChange={setSkip} hint="Approved default: 50%." />
      <TextInput label="Closure credit (% of the meal rate)" inputMode="decimal" value={closure} onChange={setClosure} hint="For a scheduled meal that was not served. Approved default: 100%." />
      <TextInput label="Skip cutoff (minutes before service)" inputMode="numeric" value={cutoff} onChange={setCutoff} hint="Approved default: 120." />
      <Select
        label="Collections no plan covers"
        value={uncovered}
        onChange={(v) => setUncovered(v as "IGNORE" | "FLAG")}
        options={[
          { value: "FLAG", label: "List them for review (recommended)" },
          { value: "IGNORE", label: "Ignore them" },
        ]}
      />
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <p className="text-xs text-slate-600">Fees are prepaid: posted when a month opens. Uncovered collections are never charged automatically.</p>
    </FormDialog>
  );
}

