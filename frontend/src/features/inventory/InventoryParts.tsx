import {
  INVENTORY_LIMITS,
  parseQuantity,
  STOCK_UNIT_LABELS,
  STOCK_UNITS,
  WHOLE_UNITS,
  type InventoryItemView,
  type StockMovementKind,
  type StockMovementView,
  type StockUnit,
} from "@aaharvatika/shared";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button, CancelButton } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatMenuDate, shiftDate } from "../menu-days/day-state";
import { Pill, Segmented } from "../billing/look";
import { formatPaise, parseRupees } from "../billing/money";
import { FormDialog, Select, TextArea, TextInput } from "../billing/ui";
import { useCreateInventoryItem, useRecordStock, useStockMovements, useUpdateInventoryItem } from "./inventory.queries";

export const KIND_LABEL: Record<StockMovementKind, string> = {
  PURCHASE: "Purchase",
  STOCK_IN: "Stock in",
  USAGE: "Used",
  WASTAGE: "Wasted",
  ADJUSTMENT: "Stock count",
};
const KIND_HINT: Record<StockMovementKind, string> = {
  PURCHASE: "Bought stock, with what it cost if you know it. Adds to stock.",
  STOCK_IN: "Stock that arrived without a purchase (opening stock, a gift, returned). Adds to stock.",
  USAGE: "Taken out for cooking. Takes away from stock.",
  WASTAGE: "Spoiled, spilled or thrown away. Takes away from stock.",
  ADJUSTMENT: "You counted what is in the store: the stock becomes that amount.",
};
const KINDS = Object.keys(KIND_LABEL) as StockMovementKind[];

/** Each kind's icon path and colours: the icon chip, and the colour of its quantity and timeline dot. */
export const KIND_LOOK: Record<StockMovementKind, { path: string; chip: string; text: string; dot: string }> = {
  PURCHASE: { path: "M12 5v14M5 12h14", chip: "bg-[#eef0f7] text-[#3b4a7a]", text: "text-[#3b4a7a]", dot: "border-[#3b4a7a]" },
  STOCK_IN: { path: "M4 12h12M12 6l6 6-6 6", chip: "bg-[#eef0f7] text-[#3b4a7a]", text: "text-[#3b4a7a]", dot: "border-[#3b4a7a]" },
  USAGE: { path: "M5 12h14", chip: "bg-[#f3ece2] text-[#5b4636]", text: "text-[#5b4636]", dot: "border-[#5b4636]" },
  WASTAGE: { path: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", chip: "bg-brand-50 text-brand-700", text: "text-brand-700", dot: "border-brand-700" },
  ADJUSTMENT: { path: "M9 11l3 3 8-8M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9", chip: "bg-[#fbf0d9] text-[#8a5a12]", text: "text-[#8a5a12]", dot: "border-[#8a5a12]" },
};

export function KindIcon({ kind, className = "size-4" }: { kind: StockMovementKind; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d={KIND_LOOK[kind].path} />
    </svg>
  );
}

export const unitLabel = (unit: StockUnit) => STOCK_UNIT_LABELS[unit];
/** "2.5 kg". */
export const amountText = (quantity: string, unit: StockUnit) => `${quantity} ${unitLabel(unit)}`;
/** Thousandths back to a decimal string: 2500 → "2.5". */
export const milliText = (milli: number) => String(Number((milli / 1000).toFixed(3)));

/** A quantity the user typed, checked like the server does; returns an error message or null. */
export function quantityError(text: string, unit: StockUnit, options: { allowZero?: boolean } = {}): string | null {
  const milli = parseQuantity(text);
  if (milli === null) return "Enter a number with at most 3 decimals";
  if (!options.allowZero && milli === 0) return "Enter more than 0";
  if (milli > INVENTORY_LIMITS.maxQuantity * 1000) return "That is more than can be recorded";
  if (WHOLE_UNITS.includes(unit) && milli % 1000 !== 0) return `Use whole numbers for ${unitLabel(unit)}`;
  return null;
}

export function StockStatus({ item }: { item: InventoryItemView }) {
  if (item.archived) return <Pill tone="stone">Archived</Pill>;
  if (item.low) return <Pill tone="due">Low stock</Pill>;
  return <Pill tone="stone">In stock</Pill>;
}

/**
 * Stock against the low level: the bar runs to three times the low level, so the red mark sits a third of the way along.
 * Nothing is drawn without a low level, because there is nothing to measure against.
 */
export function StockBar({ item, size = "sm" }: { item: InventoryItemView; size?: "sm" | "lg" }) {
  const low = item.lowStockLevel ? parseQuantity(item.lowStockLevel) : null;
  const balance = parseQuantity(item.balance) ?? 0;
  if (!low) return null;
  const pct = Math.max(3, Math.min(100, Math.round((balance / (low * 3)) * 100)));
  return (
    <span aria-hidden="true" className={`relative block rounded-full bg-[#f3ece2] ${size === "lg" ? "h-2.5" : "h-1.5"}`}>
      <span className={`absolute inset-y-0 left-0 rounded-full ${item.low ? "bg-brand-600" : "bg-[#5b524a]"}`} style={{ width: `${pct}%` }} />
      <span className="absolute -inset-y-1 left-1/3 w-0.5 rounded-full bg-brand-600" />
    </span>
  );
}

/** Add an ingredient, or change its name and low-stock level (the unit is fixed once created). */
export function IngredientDialog({ messId, item, onClose }: { messId: string; item?: InventoryItemView; onClose: () => void }) {
  const create = useCreateInventoryItem(messId);
  const update = useUpdateInventoryItem(messId, item?.id ?? "");
  const save = item ? update : create;
  const [name, setName] = useState(item?.name ?? "");
  const [unit, setUnit] = useState<StockUnit>(item?.unit ?? "KG");
  const [low, setLow] = useState(item?.lowStockLevel ?? "");
  const [tried, setTried] = useState(false);
  const nameError = name.trim() ? null : "Enter a name";
  const lowError = low.trim() ? quantityError(low, unit, { allowZero: true }) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (nameError || lowError) return;
    const body = { name: name.trim(), lowStockLevel: low.trim() || null };
    save.mutate(item ? body : { ...body, unit }, { onSuccess: onClose });
  };
  return (
    <Modal title={item ? `Edit ${item.name}` : "Add an ingredient"} onClose={onClose} busy={save.isPending}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <TextInput label="Name" value={name} onChange={setName} error={tried ? nameError : null} placeholder="e.g. Basmati rice" />
        {item ? (
          <p className="text-sm text-slate-600">Counted in {unitLabel(item.unit)} (the unit cannot change).</p>
        ) : (
          <Select label="Unit" value={unit} onChange={(v) => setUnit(v as StockUnit)} options={STOCK_UNITS.map((u) => ({ value: u, label: unitLabel(u) }))} />
        )}
        <TextInput
          label={`Low-stock level (${unitLabel(item?.unit ?? unit)})`}
          value={low}
          onChange={setLow}
          inputMode="decimal"
          hint="Optional. At or below this the ingredient shows as low."
          error={tried ? lowError : null}
        />
        {save.isError ? <Alert tone="error">{describeError(save.error).message}</Alert> : null}
        <div className="flex justify-end gap-2">
          <CancelButton onClick={onClose} disabled={save.isPending} />
          <Button type="submit" variant="primary" loading={save.isPending}>
            {item ? "Save" : "Add ingredient"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Choose the ingredient first (the page's own Record stock button), then the Record stock dialog opens for it. */
export function PickIngredientDialog({ items, onClose, onPick }: { items: InventoryItemView[]; onClose: () => void; onPick: (item: InventoryItemView) => void }) {
  const [value, setValue] = useState(items[0]?.id ?? "");
  return (
    <FormDialog
      title="Record stock"
      onClose={onClose}
      pending={false}
      error={null}
      submitLabel="Next"
      submitDisabled={!value}
      onSubmit={() => {
        const item = items.find((i) => i.id === value);
        if (item) onPick(item);
      }}
    >
      {items.length === 0 ? (
        <p>Add an ingredient first.</p>
      ) : (
        <Select label="Ingredient" value={value} onChange={setValue} options={items.map((i) => ({ value: i.id, label: `${i.name} (${amountText(i.balance, i.unit)})` }))} />
      )}
    </FormDialog>
  );
}

/** Record one stock movement for an ingredient. Nothing is ever deducted automatically. */
export function RecordStockDialog({ messId, item, businessDate, onClose }: { messId: string; item: InventoryItemView; businessDate: string; onClose: () => void }) {
  const record = useRecordStock(messId);
  const [kind, setKind] = useState<StockMovementKind>("PURCHASE");
  const [quantity, setQuantity] = useState("");
  const [date, setDate] = useState(businessDate);
  const [cost, setCost] = useState("");
  const [supplier, setSupplier] = useState("");
  const [reason, setReason] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [tried, setTried] = useState(false);
  const incoming = kind === "PURCHASE" || kind === "STOCK_IN";
  const counting = kind === "ADJUSTMENT";
  const needsReason = kind === "WASTAGE" || counting;

  const qError = quantityError(quantity, item.unit, { allowZero: counting });
  const outError = !qError && (kind === "USAGE" || kind === "WASTAGE") && parseQuantity(quantity)! > parseQuantity(item.balance)! ? `Only ${amountText(item.balance, item.unit)} in stock` : null;
  const earliest = shiftDate(businessDate, -INVENTORY_LIMITS.maxDaysBack);
  const dateError = !date ? "Choose a date" : date > businessDate ? "Not a future date" : date < earliest ? `Not before ${formatMenuDate(earliest, "short")}` : null;
  const costPaise = cost.trim() ? parseRupees(cost) : null;
  const costError = kind === "PURCHASE" && cost.trim() && costPaise === null ? "Enter an amount in rupees" : null;
  const reasonError = needsReason && reason.trim().length < 3 ? "Give a reason (at least 3 characters)" : null;
  const expiryError = incoming && expiresOn && expiresOn < date ? "Not before the purchase date" : null;

  // What the stock becomes, shown while typing; only once the quantity reads as a number.
  const typed = qError ? null : parseQuantity(quantity);
  const before = parseQuantity(item.balance) ?? 0;
  const after = typed === null ? null : counting ? typed : incoming ? before + typed : before - typed;
  const low = item.lowStockLevel ? parseQuantity(item.lowStockLevel) : null;
  const goesLow = after !== null && after >= 0 && !incoming && low !== null && after <= low && before > low;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (qError || outError || dateError || costError || expiryError || reasonError) return;
    const common = { kind, occurredOn: date, reason: reason.trim() || null };
    const body = counting
      ? { ...common, countedQuantity: quantity.trim() }
      : {
          ...common,
          quantity: quantity.trim(),
          ...(kind === "PURCHASE" ? { costPaise, supplier: supplier.trim() || null } : {}),
          ...(incoming && expiresOn ? { expiresOn } : {}),
        };
    record.mutate({ itemId: item.id, body }, { onSuccess: onClose });
  };
  const available = record.error instanceof ApiError && record.error.code === "INSUFFICIENT_STOCK" ? (record.error.details as { available?: string } | undefined)?.available : undefined;

  return (
    <Modal title={`Record stock: ${item.name}`} onClose={onClose} busy={record.isPending}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <p className="text-sm text-[#5b524a]">
          In stock now: <span className="font-semibold text-charcoal">{amountText(item.balance, item.unit)}</span>
        </p>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-charcoal">What happened</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {KINDS.map((k) => {
              const on = k === kind;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setKind(k)}
                  className={`flex flex-col items-start gap-2 rounded-2xl p-3 text-left text-[0.8125rem] font-semibold transition-colors ${
                    on ? "border-2 border-brand-600 bg-brand-50 p-[0.6875rem] text-brand-700" : "border border-[#efe6da] bg-white text-charcoal hover:border-[#e7ddd0]"
                  }`}
                >
                  <span className={`grid size-7 place-items-center rounded-[0.625rem] ${on ? "bg-white text-brand-700" : KIND_LOOK[k].chip}`}>
                    <KindIcon kind={k} />
                  </span>
                  {KIND_LABEL[k]}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-[#6b6158]">{KIND_HINT[kind]}</p>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput label={counting ? `Counted (${unitLabel(item.unit)})` : `Quantity (${unitLabel(item.unit)})`} value={quantity} onChange={setQuantity} inputMode="decimal" error={tried ? (qError ?? outError) : null} />
          <TextInput label="Date" type="date" value={date} onChange={setDate} error={tried ? dateError : null} />
        </div>
        {after !== null ? (
          <p role="status" className={`flex flex-wrap items-baseline justify-between gap-2 rounded-2xl border px-4 py-3 ${after < 0 ? "border-[#f3d3ca] bg-brand-50" : "border-[#f0e6d8] bg-cream"}`}>
            <span className="text-[0.8125rem] text-[#5b524a]">Stock after</span>
            <span className="font-display text-lg font-semibold text-charcoal">
              {amountText(item.balance, item.unit)} <span aria-hidden="true" className="text-[#9a8f84]">→</span>
              <span className="sr-only">becomes</span> {after < 0 ? "not enough" : amountText(milliText(after), item.unit)}
            </span>
            {goesLow ? <span className="w-full text-xs font-semibold text-brand-700">This takes it to its low level, so it will show as low.</span> : null}
          </p>
        ) : null}
        {kind === "PURCHASE" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextInput label="Cost (₹)" value={cost} onChange={setCost} inputMode="decimal" hint="Optional" error={tried ? costError : null} />
            <TextInput label="Supplier" value={supplier} onChange={setSupplier} hint="Optional" />
          </div>
        ) : null}
        {incoming ? <TextInput label="Expiry date" type="date" value={expiresOn} onChange={setExpiresOn} hint="Optional: you are warned a week before" error={tried ? expiryError : null} /> : null}
        <TextArea label={needsReason ? "Reason" : "Note (optional)"} value={reason} onChange={setReason} error={tried ? reasonError : null} />
        {record.isError ? (
          <Alert tone="error">
            {describeError(record.error).message}
            {available ? ` Available: ${amountText(available, item.unit)}.` : ""}
          </Alert>
        ) : null}
        <div className="flex justify-end gap-2">
          <CancelButton onClick={onClose} disabled={record.isPending} />
          <Button type="submit" variant="primary" loading={record.isPending}>
            Record
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type KindFilter = "all" | "in" | "out" | "count";
const KIND_GROUP: Record<StockMovementKind, Exclude<KindFilter, "all">> = { PURCHASE: "in", STOCK_IN: "in", USAGE: "out", WASTAGE: "out", ADJUSTMENT: "count" };

/** How a movement reads in the history: what happened, in the past tense. */
const HISTORY_LABEL: Record<StockMovementKind, string> = { PURCHASE: "Bought", STOCK_IN: "Stocked in", USAGE: "Used", WASTAGE: "Wasted", ADJUSTMENT: "Counted" };

const dayText = (date: string, today: string | undefined) =>
  today && date === today ? "Today" : today && date === shiftDay(today, -1) ? "Yesterday" : formatMenuDate(date, "short");
const shiftDay = (date: string, by: number) => new Date(Date.parse(`${date}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

/** One history line's detail: when, cost, supplier, note and who, joined with dots. */
export const movementNote = (m: StockMovementView, withDate: boolean, today?: string) =>
  [withDate ? dayText(m.occurredOn, today) : null, m.costPaise !== null ? formatPaise(m.costPaise) : null, m.supplier, m.reason, m.recordedBy].filter(Boolean).join(" · ");

/**
 * Stock history, newest first, as a timeline: the whole mess's (beside the store: the latest few, "See all" for the
 * rest) or one ingredient's (grouped by day, with an In / Out / Counts switch). Read-only: history is never edited.
 */
export function MovementHistory({ messId, itemId, title = "Stock history", actions, compact, today }: { messId: string; itemId?: string; title?: string; actions?: ReactNode; compact?: number; today?: string }) {
  const history = useStockMovements(messId, itemId);
  const [filter, setFilter] = useState<KindFilter>("all");
  const [expanded, setExpanded] = useState(false);
  const all = history.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = filter === "all" ? all : all.filter((m) => KIND_GROUP[m.kind] === filter);
  const short = compact !== undefined && !expanded;
  const rows = short ? filtered.slice(0, compact) : filtered;
  const canExpand = compact !== undefined && (filtered.length > compact || history.hasNextPage);
  const days = itemId ? [...new Set(rows.map((m) => m.occurredOn))] : [];

  const line = (m: StockMovementView, withDate: boolean) => (
    <li key={m.id} className="relative flex items-start gap-3 pb-3.5 pl-7 last:pb-0.5 before:absolute before:top-4 before:bottom-0 before:left-[0.4375rem] before:w-0.5 before:bg-[#f3ece2] last:before:hidden">
      <span aria-hidden="true" className={`absolute top-0.5 left-0 size-4 rounded-full border-2 bg-white ${KIND_LOOK[m.kind].dot}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-charcoal">
          <strong className="font-semibold">{HISTORY_LABEL[m.kind]}</strong>
          {itemId ? null : ` · ${m.itemName}`}
        </span>
        <span className="block truncate text-xs text-[#6b6158]" title={movementNote(m, withDate, today) || undefined}>
          {movementNote(m, withDate, today) || "—"}
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className={`block text-sm font-bold tabular-nums ${KIND_LOOK[m.kind].text}`}>
          {m.kind === "ADJUSTMENT" ? `→ ${amountText(m.balanceAfter, m.unit)}` : `${m.quantity.startsWith("-") ? m.quantity.replace("-", "−") : m.quantity.startsWith("+") ? m.quantity : `+${m.quantity}`} ${unitLabel(m.unit)}`}
        </span>
        {itemId && m.kind !== "ADJUSTMENT" ? <span className="block text-xs text-[#6b6158]">{amountText(m.balanceAfter, m.unit)} after</span> : null}
      </span>
    </li>
  );

  return (
    <section aria-label={title} className="rounded-3xl border border-[#efe6da] bg-white px-5 pt-[1.125rem] pb-4">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-xl font-semibold text-charcoal">{title}</h2>
        {itemId ? (
          <Segmented
            label="Show"
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "in", label: "In" },
              { value: "out", label: "Out" },
              { value: "count", label: "Counts" },
            ]}
          />
        ) : null}
        {canExpand ? (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className="rounded-full px-2 py-1 text-[0.8125rem] font-semibold text-charcoal hover:bg-[#f3ece2]">
            {expanded ? "Show fewer" : "See all"}
          </button>
        ) : null}
        {actions}
      </div>
      {history.isPending ? (
        <p className="text-sm text-[#6b6158]">Loading…</p>
      ) : history.isError ? (
        <Alert tone="error">{describeError(history.error).message}</Alert>
      ) : all.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-[#e7ddd0] px-4 py-5 text-sm text-[#6b6158]">No stock recorded yet.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-[#6b6158]">Nothing of this kind in what is loaded.</p>
      ) : itemId ? (
        <div className="space-y-3">
          {days.map((day) => (
            <div key={day}>
              <h3 className="mb-2 font-display text-[0.9375rem] font-semibold text-brand-700">{formatMenuDate(day)}</h3>
              <ol className="ml-1.5">{rows.filter((m) => m.occurredOn === day).map((m) => line(m, false))}</ol>
            </div>
          ))}
        </div>
      ) : (
        <ol className="ml-1.5">{rows.map((m) => line(m, true))}</ol>
      )}
      {history.hasNextPage && !short ? (
        <Button size="sm" className="mt-3" onClick={() => void history.fetchNextPage()} loading={history.isFetchingNextPage}>
          Load older
        </Button>
      ) : null}
    </section>
  );
}
