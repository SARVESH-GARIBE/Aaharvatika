import {
  INVENTORY_LIMITS,
  parseQuantity,
  STOCK_UNIT_LABELS,
  STOCK_UNITS,
  WHOLE_UNITS,
  type InventoryItemView,
  type StockMovementKind,
  type StockUnit,
} from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button, CancelButton } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatMenuDate, shiftDate } from "../menu-days/day-state";
import { formatPaise, parseRupees } from "../billing/money";
import { Select, TextArea, TextInput } from "../billing/ui";
import { useCreateInventoryItem, useRecordStock, useStockMovements, useUpdateInventoryItem } from "./inventory.queries";

export const KIND_LABEL: Record<StockMovementKind, string> = {
  PURCHASE: "Purchase",
  STOCK_IN: "Stock in",
  USAGE: "Used",
  WASTAGE: "Wasted",
  ADJUSTMENT: "Stock count",
};
const KIND_HINT: Record<StockMovementKind, string> = {
  PURCHASE: "Bought stock, with what it cost if you know it.",
  STOCK_IN: "Stock that arrived without a purchase (opening stock, a gift, returned).",
  USAGE: "Taken out for cooking.",
  WASTAGE: "Spoiled, spilled or thrown away.",
  ADJUSTMENT: "You counted what is in the store: the stock becomes that amount.",
};

export const unitLabel = (unit: StockUnit) => STOCK_UNIT_LABELS[unit];
/** "2.5 kg". */
export const amountText = (quantity: string, unit: StockUnit) => `${quantity} ${unitLabel(unit)}`;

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
  if (item.archived) return <Badge tone="neutral">Archived</Badge>;
  if (item.low) return <Badge tone="warning">Low stock</Badge>;
  return <Badge tone="success">In stock</Badge>;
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
        <p className="text-sm text-slate-600">In stock now: <span className="font-semibold text-charcoal">{amountText(item.balance, item.unit)}</span></p>
        <Select label="What happened" value={kind} onChange={(v) => setKind(v as StockMovementKind)} options={(Object.keys(KIND_LABEL) as StockMovementKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))} hint={KIND_HINT[kind]} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput label={counting ? `Counted (${unitLabel(item.unit)})` : `Quantity (${unitLabel(item.unit)})`} value={quantity} onChange={setQuantity} inputMode="decimal" error={tried ? (qError ?? outError) : null} />
          <TextInput label="Date" type="date" value={date} onChange={setDate} error={tried ? dateError : null} />
        </div>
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

/** Stock history, newest first: one ingredient's, or the whole mess's. Read-only (history is never edited). */
export function MovementHistory({ messId, itemId, title = "Stock history" }: { messId: string; itemId?: string; title?: string }) {
  const history = useStockMovements(messId, itemId);
  const rows = history.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {history.isPending ? (
        <p className="text-sm text-slate-600">Loading…</p>
      ) : history.isError ? (
        <Alert tone="error">{describeError(history.error).message}</Alert>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line-strong bg-white/70 px-4 py-5 text-sm text-slate-600">No stock recorded yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="border-b border-line bg-canvas text-xs uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Date</th>
                {itemId ? null : <th scope="col" className="px-3 py-2 font-medium">Ingredient</th>}
                <th scope="col" className="px-3 py-2 font-medium">Type</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Quantity</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Stock after</th>
                <th scope="col" className="px-3 py-2 font-medium">Cost and reason</th>
                <th scope="col" className="px-3 py-2 font-medium">By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap px-3 py-2">{formatMenuDate(m.occurredOn, "short")}</td>
                  {itemId ? null : <td className="px-3 py-2 font-medium">{m.itemName}</td>}
                  <td className="px-3 py-2">{KIND_LABEL[m.kind]}</td>
                  <td className={`whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums ${m.quantity.startsWith("-") ? "text-red-700" : "text-success-700"}`}>
                    {m.quantity.replace("-", "−")} {unitLabel(m.unit)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{amountText(m.balanceAfter, m.unit)}</td>
                  <td className="px-3 py-2 text-slate-700">
                    {[m.costPaise !== null ? formatPaise(m.costPaise) : null, m.supplier, m.reason].filter(Boolean).join(" · ") || "—"}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{m.recordedBy ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.hasNextPage ? (
        <Button size="sm" onClick={() => void history.fetchNextPage()} loading={history.isFetchingNextPage}>
          Load older
        </Button>
      ) : null}
    </section>
  );
}
