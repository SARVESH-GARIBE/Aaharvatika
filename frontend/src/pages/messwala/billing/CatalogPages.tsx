import {
  billingPolicyRequestSchema,
  createItemRequestSchema,
  createPlanRequestSchema,
  type BillingItemView,
  type BillingPlanDetail,
  type BillingPlanView,
  type BillingPolicyView,
  type PlanVersionView,
} from "@aaharvatika/shared";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../../../components/ui/Alert";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { backLinkClass, inputClass, labelClass, linkClass } from "../../../components/ui/styles";
import { useToast } from "../../../components/ui/Toast";
import * as billingApi from "../../../features/billing/billing.api";
import { useBillingMutation, useItems, usePlan, usePlanBreakdown, usePlans, usePolicy } from "../../../features/billing/billing.queries";
import { formatBps, formatPaise, paiseToInput, parseRupees } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { BillingGate, ErrorNote, Failed, Field, FormDialog, Section, Select, TextInput, WEEKDAY_NAMES, formatDay, formatMonth, weekdaysLabel } from "../../../features/billing/ui";
import { useAllMealTypes } from "../../../features/publishing/publishing.queries";
import { DateInput } from "../../../components/ui/DateInput";
import { AlertIcon, ArrowLeftIcon, BoxIcon, CalendarIcon, ChevronRightIcon, ClockIcon, CloseIcon, LayersIcon, PlusIcon, UsersIcon, WalletIcon } from "../../../components/ui/icons";
import { BillingHeader, Panel, Pill, Segmented, listShell } from "../../../features/billing/look";
import { mealPhoto } from "../../../lib/images";

type MealRow = { mealTypeId: string; name: string; included: boolean; rate: string; weekdays: number[] };

// ── Plans ──────────────────────────────────────────────────────────────────────────────────────────────

export function PlansPage() {
  return <BillingGate allowPending>{({ messId, mayManage }) => <Catalog messId={messId} mayManage={mayManage} view="plans" />}</BillingGate>;
}

/** Plans and items share one screen with a switch; each keeps its own address (/billing/plans, /billing/items). */
function Catalog({ messId, mayManage, view }: { messId: string; mayManage: boolean; view: "plans" | "items" }) {
  const navigate = useNavigate();
  const [archived, setArchived] = useState<"exclude" | "include">("exclude");
  const [creating, setCreating] = useState(false);
  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader
        title="Plans & items"
        description={view === "plans" ? "Monthly plans students subscribe to. A new price is a new version; existing subscribers keep theirs." : "Extra portions and meals, charged per unit when recorded as a meal adjustment."}
        actions={
          mayManage ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <PlusIcon className="size-[1.0625rem]" strokeWidth="2.2" />
              {view === "plans" ? "New plan" : "New item"}
            </Button>
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Plans or items"
          options={[
            { value: "plans", label: "Plans" },
            { value: "items", label: "Items" },
          ]}
          value={view}
          onChange={(v) => navigate(v === "plans" ? billingPaths.plans(messId) : billingPaths.items(messId))}
        />
        <label className="ml-auto flex items-center gap-2 text-sm text-[#5b524a]">
          <input type="checkbox" className="accent-leaf" checked={archived === "include"} onChange={(e) => setArchived(e.target.checked ? "include" : "exclude")} />
          {view === "plans" ? "Show archived plans" : "Show archived items"}
        </label>
      </div>
      {view === "plans" ? (
        <Plans messId={messId} mayManage={mayManage} archived={archived} creating={creating} setCreating={setCreating} />
      ) : (
        <Items messId={messId} mayManage={mayManage} archived={archived} creating={creating} setCreating={setCreating} />
      )}
    </div>
  );
}

type CatalogProps = { messId: string; mayManage: boolean; archived: "exclude" | "include"; creating: boolean; setCreating: (v: boolean) => void };

function Plans({ messId, mayManage, archived, creating, setCreating }: CatalogProps) {
  const plans = usePlans(messId, archived);
  const [pricing, setPricing] = useState<BillingPlanView | null>(null);
  const toast = useToast();
  const done = (m: string) => {
    setCreating(false);
    setPricing(null);
    toast.show("success", m);
  };
  return (
    <>
      {plans.isPending ? (
        <ListSkeleton label="Loading plans…" rows={3} />
      ) : plans.isError ? (
        <Failed title="Could not load plans" error={plans.error} retry={() => void plans.refetch()} />
      ) : plans.data.plans.length === 0 && !mayManage ? (
        <EmptyState title="No plans yet" />
      ) : (
        <ul aria-label="Plans" className="grid gap-[1.125rem] md:grid-cols-2 xl:grid-cols-3">
          {plans.data.plans.map((p) => (
            <li key={p.id} className={`flex flex-col rounded-3xl border border-[#efe6da] bg-white p-5 ${p.archivedAt ? "opacity-70" : ""}`}>
              <div className="flex items-start justify-between gap-3">
                <span aria-hidden="true" className="flex -space-x-2.5">
                  {p.currentVersion.meals.slice(0, 3).map((m) => {
                    const photo = mealPhoto(m.mealName);
                    return photo ? (
                      <img key={m.mealTypeId} src={photo} alt="" className="size-11 rounded-full object-cover ring-[3px] ring-white" />
                    ) : (
                      <span key={m.mealTypeId} className="grid size-11 place-items-center rounded-full bg-cream text-brand-700 ring-[3px] ring-white">
                        <CalendarIcon className="size-4" />
                      </span>
                    );
                  })}
                </span>
                <span className="flex gap-1.5">
                  {p.archivedAt ? <Pill tone="stone">Archived</Pill> : null}
                  <Pill tone="amber">v{p.currentVersion.version}</Pill>
                </span>
              </div>
              <Link to={billingPaths.plan(messId, p.id)} className="mt-3 font-display text-xl font-semibold text-charcoal hover:text-brand-700">
                {p.name}
              </Link>
              <p className="mt-1">
                <span className="font-display text-[1.75rem] font-semibold tabular-nums">{formatPaise(p.currentVersion.pricePaise)}</span>
                <span className="ml-1.5 text-sm text-[#6b6158]">a month</span>
              </p>
              <ul className="mt-3 divide-y divide-[#f3ece2] border-t border-[#f3ece2] text-sm">
                {p.currentVersion.meals.map((m) => (
                  <li key={m.mealTypeId} className="flex items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-semibold text-charcoal">{m.mealName}</span> <span className="text-xs text-[#6b6158]">· {weekdaysLabel(m.weekdays)}</span>
                    </span>
                    <span className="text-xs text-[#5b524a] tabular-nums">{formatPaise(m.ratePaise)} a meal</span>
                  </li>
                ))}
              </ul>
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                <span className="mr-auto flex items-center gap-1.5 text-xs text-[#5b524a]">
                  <UsersIcon className="size-3.5" />
                  {p.currentSubscriptions} current subscriber{p.currentSubscriptions === 1 ? "" : "s"}
                </span>
                {mayManage && !p.archivedAt ? (
                  <Button size="xs" onClick={() => setPricing(p)}>
                    New price…
                  </Button>
                ) : null}
                <Link to={billingPaths.plan(messId, p.id)} aria-label={`Open ${p.name}`} className="grid size-8 place-items-center rounded-full text-[#9a8f84] hover:bg-cream hover:text-brand-700">
                  <ChevronRightIcon className="size-4" />
                </Link>
              </div>
            </li>
          ))}
          {mayManage ? (
            <li className="flex">
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex min-h-56 w-full flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-[#e2d5c3] text-[#5b524a] transition-colors hover:border-brand-600 hover:text-brand-700"
              >
                <span aria-hidden="true" className="grid size-11 place-items-center rounded-full bg-cream">
                  <PlusIcon className="size-5" />
                </span>
                <span className="font-display text-lg font-semibold">Create a plan</span>
                <span className="text-xs">Price, meals and their days</span>
              </button>
            </li>
          ) : null}
        </ul>
      )}
      {archived === "exclude" ? <p className="text-xs text-[#6b6158]">Archived plans are hidden; students already on them keep them until they change plan.</p> : null}
      {creating ? <PlanFormDialog messId={messId} onClose={() => setCreating(false)} onDone={done} /> : null}
      {pricing ? <PlanFormDialog messId={messId} plan={pricing} onClose={() => setPricing(null)} onDone={done} /> : null}
    </>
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
function PlanFormDialog({ messId, plan, onClose, onDone }: { messId: string; plan?: BillingPlanView; onClose: () => void; onDone: (message: string) => void }) {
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
        <Link to={billingPaths.plans(messId)} className={backLinkClass} aria-label="Back to Plans & items" title="Back to Plans & items">
          <ArrowLeftIcon className="size-4" />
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
          <DateInput type="month" value={shownMonth} onChange={(e) => setMonth(e.target.value)} className={`${inputClass} mt-1`} />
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
  return <BillingGate allowPending>{({ messId, mayManage }) => <Catalog messId={messId} mayManage={mayManage} view="items" />}</BillingGate>;
}

function Items({ messId, mayManage, archived, creating, setCreating }: CatalogProps) {
  const items = useItems(messId, archived);
  const [editing, setEditing] = useState<BillingItemView | null>(null);
  const archive = useBillingMutation(messId, (v: { id: string; archived: boolean }) => billingApi.setItemArchived(messId, v.id, v.archived));
  const toast = useToast();
  return (
    <>
      <ErrorNote error={archive.error} />
      {items.isPending ? (
        <ListSkeleton label="Loading items…" rows={3} />
      ) : items.isError ? (
        <Failed title="Could not load items" error={items.error} retry={() => void items.refetch()} />
      ) : items.data.items.length === 0 ? (
        <EmptyState title="No items yet" />
      ) : (
        <ul aria-label="Items" className={listShell}>
          {items.data.items.map((i) => (
            <li key={i.id} className={`flex flex-wrap items-center gap-3 px-5 py-3.5 text-sm ${i.archivedAt ? "opacity-70" : ""}`}>
              <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-xl ${i.kind === "PORTION" ? "bg-[#fbf0d9] text-[#8a5a12]" : "bg-brand-50 text-brand-700"}`}>
                {i.kind === "PORTION" ? <BoxIcon className="size-[1.0625rem]" /> : <LayersIcon className="size-[1.0625rem]" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-charcoal">{i.name}</span>
                  <Pill tone={i.kind === "PORTION" ? "amber" : "due"}>{i.kind === "PORTION" ? "Portion" : "Meal"}</Pill>
                  {i.archivedAt ? <Pill tone="stone">Archived</Pill> : null}
                </p>
                <p className="text-xs text-[#5b524a]">
                  {formatPaise(i.currentVersion.unitPricePaise)} per unit
                  {i.currentVersion.reductionCreditPaise !== null ? ` · credit ${formatPaise(i.currentVersion.reductionCreditPaise)} per unit less` : ""}
                </p>
                <p className="text-xs text-[#9a8f84]">{i.currentVersion.mealTypes.map((m) => m.mealName).join(", ")}</p>
              </div>
              {mayManage ? (
                <span className="flex gap-2">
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
      {creating || editing ? (
        <ItemFormDialog
          messId={messId}
          item={editing ?? undefined}
          onClose={() => {
            setEditing(null);
            setCreating(false);
          }}
          onDone={(m) => {
            setEditing(null);
            setCreating(false);
            toast.show("success", m);
          }}
        />
      ) : null}
    </>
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
    <div className="space-y-[1.375rem]">
      <BillingHeader
        title="Billing policy"
        description="The rules every month is billed by. A change starts from a later month; past months keep their rules."
        actions={
          mayManage ? (
            <Button variant="primary" onClick={() => setEditing(true)}>
              New policy…
            </Button>
          ) : null
        }
      />
      {p.current ? (
        <Panel title="In effect today" actions={<span className="text-xs text-[#6b6158]">Since {formatDay(p.current.effectiveFrom, "short")} · by {p.current.createdByName}</span>}>
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {policyRules(p.current).map((r) => (
              <div key={r.label} className="flex flex-col gap-1.5 rounded-2xl bg-cream p-4">
                <span aria-hidden="true" className={`grid size-8 place-items-center rounded-xl ${r.tone}`}>
                  <r.icon className="size-4" />
                </span>
                <dt className="text-[0.8125rem] font-semibold text-[#5b524a]">{r.label}</dt>
                <dd className="font-display text-lg leading-snug font-semibold text-charcoal">{r.value}</dd>
                <dd className="text-xs text-[#6b6158]">{r.example}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      ) : (
        <Alert tone="info" title="Billing is not enabled yet">
          Without a policy, meal passes follow the earlier rule and no billing month can be opened.
        </Alert>
      )}
      {p.upcoming.map((u) => (
        <section key={u.id} aria-label="Upcoming" className="rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
          <p className="text-[0.8125rem] font-semibold text-[#e3efe0]">Upcoming change</p>
          <h2 className="font-display text-2xl font-semibold">From {formatDay(u.effectiveFrom)}</h2>
          <dl className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {policyRules(u).slice(0, 4).map((r, i) => {
              const before = p.current ? policyRules(p.current)[i]?.value : null;
              const same = before === r.value;
              return (
                <div key={r.label} className="rounded-2xl bg-white/12 px-4 py-3">
                  <dt className="text-xs text-[#e3efe0]">{r.label}</dt>
                  <dd className="mt-0.5 text-sm font-semibold">
                    {before && !same ? (
                      <>
                        <span className="text-white/60 line-through">{before}</span> → {r.value}
                      </>
                    ) : (
                      <>
                        {r.value}
                        {same ? <span className="ml-1.5 text-xs font-normal text-[#e3efe0]">same</span> : null}
                      </>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      ))}
      {p.history.length > 0 ? (
        <Panel title="History" bodyClass="pb-2">
          <ul className="divide-y divide-[#f3ece2] text-sm">
            {p.history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
                <span className="font-semibold text-charcoal">From {formatDay(h.effectiveFrom, "short")}</span>
                <span className="text-[#5b524a]">
                  skip credit {formatBps(h.skipCreditBps)} · closure credit {formatBps(h.closureCreditBps)} · cutoff {h.skipCutoffMinutes} min
                </span>
                <span className="ml-auto text-xs text-[#9a8f84]">by {h.createdByName}</span>
              </li>
            ))}
          </ul>
        </Panel>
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

const EXAMPLE_RATE = 5_000;
const clockLabel = (minutes: number) => {
  const m = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

/** Each rule with a worked example in rupees (a ₹50 meal, lunch at 12:30). */
function policyRules(policy: BillingPolicyView) {
  const lunch = 12 * 60 + 30;
  return [
    { label: "Skip credit", value: `${formatBps(policy.skipCreditBps)} of the meal rate`, example: `A ₹50 meal skipped in time: ${formatPaise(Math.round((EXAMPLE_RATE * policy.skipCreditBps) / 10_000))} back`, icon: CloseIcon, tone: "bg-[#f3ece2] text-[#5b524a]" },
    { label: "Closure credit", value: `${formatBps(policy.closureCreditBps)} of the meal rate`, example: `Mess closed for a ₹50 meal: ${formatPaise(Math.round((EXAMPLE_RATE * policy.closureCreditBps) / 10_000))} back`, icon: CalendarIcon, tone: "bg-[#e3efe0] text-leaf-dark" },
    { label: "Skip cutoff", value: `${policy.skipCutoffMinutes} minutes before service`, example: `Lunch at 12:30 pm: tell the mess by ${clockLabel(lunch - policy.skipCutoffMinutes)}`, icon: ClockIcon, tone: "bg-[#fbf0d9] text-[#8a5a12]" },
    { label: "Uncovered collections", value: policy.uncoveredCollections === "FLAG" ? "Listed for review" : "Ignored", example: policy.uncoveredCollections === "FLAG" ? "Meals taken without a plan are listed when the month closes" : "Meals taken without a plan are not listed", icon: AlertIcon, tone: "bg-brand-50 text-brand-700" },
    { label: "Plan fees", value: "Paid in advance", example: "A month's fee is posted when the month opens", icon: WalletIcon, tone: "bg-[#e3efe0] text-leaf-dark" },
  ];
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

