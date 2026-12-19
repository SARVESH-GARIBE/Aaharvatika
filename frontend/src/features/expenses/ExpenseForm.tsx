import {
  createExpenseSchema,
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_PAYMENT_LABELS,
  EXPENSE_PAYMENT_METHODS,
  type ExpenseCategory,
  type ExpenseDetailView,
  type ExpensePaymentMethod,
  type ReceiptDraft,
} from "@aaharvatika/shared";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { fieldErrorClass, inputClass, labelClass } from "../../components/ui/styles";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatPaise, paiseToInput, parseRupees } from "../billing/money";

export interface ExpenseValues {
  vendor: string;
  spentOn: string;
  category: ExpenseCategory;
  paymentMethod: ExpensePaymentMethod;
  total: string;
  tax: string;
  notes: string;
  lines: { key: number; id?: string; name: string; quantity: string; unitPrice: string; amount: string; stocked: boolean }[];
}
let nextKey = 0;
const money = (paise: number | null) => (paise === null ? "" : paiseToInput(paise));
export const emptyValues = (today: string): ExpenseValues => ({ vendor: "", spentOn: today, category: "GROCERY", paymentMethod: "CASH", total: "", tax: "", notes: "", lines: [] });
/** A scan only fills the form; the person reviews it and presses Save. Unread values stay empty. */
export const valuesFromDraft = (d: ReceiptDraft, today: string): ExpenseValues => ({
  ...emptyValues(today),
  vendor: d.vendor ?? "",
  spentOn: d.spentOn ?? "",
  total: money(d.totalPaise),
  tax: money(d.taxPaise),
  lines: d.lines.map((l) => ({ key: ++nextKey, name: l.name, quantity: l.quantity ?? "", unitPrice: money(l.unitPricePaise), amount: money(l.amountPaise), stocked: false })),
});
export const valuesFromExpense = (e: ExpenseDetailView): ExpenseValues => ({
  vendor: e.vendor, spentOn: e.spentOn, category: e.category, paymentMethod: e.paymentMethod, total: money(e.totalPaise), tax: e.taxPaise ? money(e.taxPaise) : "", notes: e.notes ?? "",
  lines: e.lines.map((l) => ({ key: ++nextKey, id: l.id, name: l.name, quantity: l.quantity ?? "", unitPrice: money(l.unitPricePaise), amount: money(l.amountPaise), stocked: l.stock !== null })),
});

export interface ExpensePayload {
  vendor: string;
  spentOn: string;
  category: ExpenseCategory;
  paymentMethod: ExpensePaymentMethod;
  totalPaise: number;
  taxPaise: number;
  notes: string | null;
  lines: { id?: string; name: string; quantity: string | null; unitPricePaise: number | null; amountPaise: number }[];
  acknowledgeTotalMismatch: boolean;
  allowDuplicate: boolean;
}

export function ExpenseForm({ initial, saving, error, submitLabel, onSubmit, onCancel }: {
  initial: ExpenseValues;
  saving: boolean;
  error: unknown;
  submitLabel: string;
  onSubmit: (payload: ExpensePayload) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const [problems, setProblems] = useState<string[]>([]);
  const [ack, setAck] = useState({ mismatch: false, duplicate: false });
  const set = (patch: Partial<ExpenseValues>) => setV({ ...v, ...patch });
  const setLine = (key: number, patch: Partial<ExpenseValues["lines"][number]>) => set({ lines: v.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });
  const code = error instanceof ApiError ? error.code : null;
  const itemsPaise = v.lines.reduce((a, l) => a + (parseRupees(l.amount) ?? 0), 0);

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: string[] = [];
    const amount = (text: string, what: string, required: boolean) => {
      if (!text.trim() || /^0+(\.0+)?$/.test(text.trim())) return required ? (found.push(`Enter ${what}`), 0) : 0;
      const paise = parseRupees(text);
      if (paise === null) found.push(`${what} is not an amount`);
      return paise ?? 0;
    };
    const payload: ExpensePayload = {
      vendor: v.vendor.trim(),
      spentOn: v.spentOn,
      category: v.category,
      paymentMethod: v.paymentMethod,
      totalPaise: amount(v.total, "the total", true),
      taxPaise: amount(v.tax, "the tax", false),
      notes: v.notes.trim() || null,
      lines: v.lines.map((l, i) => ({
        ...(l.id ? { id: l.id } : {}),
        name: l.name.trim(),
        quantity: l.quantity.trim() || null,
        unitPricePaise: l.unitPrice.trim() ? amount(l.unitPrice, `item ${i + 1} price`, false) : null,
        amountPaise: amount(l.amount, `item ${i + 1} amount`, false),
      })),
      acknowledgeTotalMismatch: ack.mismatch,
      allowDuplicate: ack.duplicate,
    };
    const parsed = createExpenseSchema.safeParse(payload);
    if (!parsed.success) for (const issue of parsed.error.issues) if (issue.path[0] !== "totalPaise") found.push(issue.path[0] === "lines" ? `Item ${Number(issue.path[1]) + 1}: ${issue.message}` : issue.message);
    setProblems([...new Set(found)]);
    if (!found.length) onSubmit(payload);
  }

  const field = (id: string, label: string, control: ReactNode) => (
    <div className="min-w-0">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {control}
    </div>
  );

  return (
    <form noValidate onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("expense-vendor", "Vendor", <input id="expense-vendor" className={inputClass} value={v.vendor} onChange={(e) => set({ vendor: e.target.value })} />)}
        {field("expense-date", "Date", <input id="expense-date" type="date" className={inputClass} value={v.spentOn} onChange={(e) => set({ spentOn: e.target.value })} />)}
        {field("expense-total", "Total (₹)", <input id="expense-total" inputMode="decimal" className={inputClass} value={v.total} onChange={(e) => set({ total: e.target.value })} />)}
        {field("expense-tax", "Tax (₹)", <input id="expense-tax" inputMode="decimal" className={inputClass} value={v.tax} onChange={(e) => set({ tax: e.target.value })} />)}
        {field(
          "expense-category",
          "Category",
          <select id="expense-category" className={inputClass} value={v.category} onChange={(e) => set({ category: e.target.value as ExpenseCategory })}>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {EXPENSE_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>,
        )}
        {field(
          "expense-method",
          "Payment method",
          <select id="expense-method" className={inputClass} value={v.paymentMethod} onChange={(e) => set({ paymentMethod: e.target.value as ExpensePaymentMethod })}>
            {EXPENSE_PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {EXPENSE_PAYMENT_LABELS[m]}
              </option>
            ))}
          </select>,
        )}
      </div>
      {field("expense-notes", "Notes", <input id="expense-notes" className={inputClass} maxLength={500} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />)}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-charcoal">Items (optional)</legend>
        {v.lines.map((l, i) => (
          <div key={l.key} className="grid grid-cols-6 gap-2 rounded-xl border border-line bg-canvas p-2">
            <input aria-label={`Item ${i + 1} name`} placeholder="Item" className={`${inputClass} col-span-6 sm:col-span-2`} disabled={l.stocked} value={l.name} onChange={(e) => setLine(l.key, { name: e.target.value })} />
            <input aria-label={`Item ${i + 1} quantity`} placeholder="Qty" inputMode="decimal" className={`${inputClass} col-span-2 sm:col-span-1`} disabled={l.stocked} value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
            <input aria-label={`Item ${i + 1} unit price`} placeholder="Rate ₹" inputMode="decimal" className={`${inputClass} col-span-2 sm:col-span-1`} value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} />
            <input aria-label={`Item ${i + 1} amount`} placeholder="Amount ₹" inputMode="decimal" className={`${inputClass} col-span-2 sm:col-span-1`} disabled={l.stocked} value={l.amount} onChange={(e) => setLine(l.key, { amount: e.target.value })} />
            {l.stocked ? (
              <span className="col-span-6 self-center text-xs text-slate-500 sm:col-span-1">In inventory</span>
            ) : (
              <Button size="sm" className="col-span-6 sm:col-span-1" aria-label={`Remove item ${i + 1}`} onClick={() => set({ lines: v.lines.filter((x) => x.key !== l.key) })}>
                Remove
              </Button>
            )}
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" onClick={() => set({ lines: [...v.lines, { key: ++nextKey, name: "", quantity: "", unitPrice: "", amount: "", stocked: false }] })}>
            Add item
          </Button>
          {v.lines.length ? <p className="text-sm text-slate-600">Items: {formatPaise(itemsPaise)}</p> : null}
        </div>
      </fieldset>

      {problems.length ? (
        <ul className={`${fieldErrorClass} list-disc pl-5`}>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {error ? <Alert tone={code === "TOTAL_MISMATCH" || code === "POSSIBLE_DUPLICATE" ? "warning" : "error"}>{describeError(error).message}</Alert> : null}
      {code === "TOTAL_MISMATCH" || ack.mismatch ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={ack.mismatch} onChange={(e) => setAck({ ...ack, mismatch: e.target.checked })} />
          The total is right, even though the items do not add up to it.
        </label>
      ) : null}
      {code === "POSSIBLE_DUPLICATE" || ack.duplicate ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={ack.duplicate} onChange={(e) => setAck({ ...ack, duplicate: e.target.checked })} />
          This is a different expense, not a duplicate.
        </label>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" variant="primary" loading={saving}>
          {submitLabel}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
