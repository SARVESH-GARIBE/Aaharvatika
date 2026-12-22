import {
  createExpenseSchema,
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_CURRENCIES,
  EXPENSE_PAYMENT_LABELS,
  EXPENSE_PAYMENT_METHODS,
  type ExpenseCategory,
  type ExpenseDetailView,
  type ExpensePaymentMethod,
  type ReceiptDraft,
  type ReceiptFieldFlags,
} from "@aaharvatika/shared";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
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
  /** Empty until chosen, when a receipt did not make it clear. */
  currency: string;
  total: string;
  tax: string;
  notes: string;
  invoiceNumber: string;
  gstin: string;
  lines: { key: number; id?: string; name: string; quantity: string; unitPrice: string; amount: string; stocked: boolean }[];
}
let nextKey = 0;
const money = (paise: number | null) => (paise === null ? "" : paiseToInput(paise));
export const emptyValues = (today: string): ExpenseValues => ({ vendor: "", spentOn: today, category: "GROCERY", paymentMethod: "CASH", currency: "INR", total: "", tax: "", notes: "", invoiceNumber: "", gstin: "", lines: [] });
/** A scan only fills the form; the person reviews it and presses Save. Unread values stay empty. */
export const valuesFromDraft = (d: ReceiptDraft, today: string): ExpenseValues => ({
  ...emptyValues(today),
  vendor: d.vendor ?? "",
  spentOn: d.spentOn ?? "",
  currency: d.currency ?? "",
  total: money(d.totalPaise),
  invoiceNumber: d.invoiceNumber ?? "",
  gstin: d.gstin ?? "",
  // Not stated on the receipt: the usual defaults stay.
  ...(d.category ? { category: d.category } : {}),
  tax: money(d.taxPaise),
  paymentMethod: d.paymentMethod ?? "CASH", // the form needs a value; a receipt that does not say is flagged "not read"
  lines: d.lines.map((l) => ({ key: ++nextKey, name: l.name, quantity: l.quantity ?? "", unitPrice: money(l.unitPricePaise), amount: money(l.amountPaise), stocked: false })),
});
export const valuesFromExpense = (e: ExpenseDetailView): ExpenseValues => ({
  vendor: e.vendor, spentOn: e.spentOn, category: e.category, paymentMethod: e.paymentMethod, currency: e.currency, total: money(e.totalPaise), tax: e.taxPaise ? money(e.taxPaise) : "", notes: e.notes ?? "", invoiceNumber: e.invoiceNumber ?? "", gstin: e.gstin ?? "",
  lines: e.lines.map((l) => ({ key: ++nextKey, id: l.id, name: l.name, quantity: l.quantity ?? "", unitPrice: money(l.unitPricePaise), amount: money(l.amountPaise), stocked: l.stock !== null })),
});

/** A receipt read while the form is open: its values, and which of them the reader was unsure about. */
export interface ScanFill {
  id: number;
  values: ExpenseValues;
  flags: ReceiptFieldFlags;
}
type Touchable = "vendor" | "spentOn" | "total" | "tax" | "category" | "paymentMethod" | "currency" | "invoiceNumber" | "gstin" | "notes" | "lines";
const FLAG_KEY: Partial<Record<Touchable, keyof ReceiptFieldFlags>> = { vendor: "vendor", spentOn: "spentOn", total: "totalPaise", tax: "taxPaise", paymentMethod: "paymentMethod", currency: "currency", invoiceNumber: "invoiceNumber", gstin: "gstin" };
const FILLED = ["vendor", "spentOn", "total", "tax", "paymentMethod", "currency", "invoiceNumber", "gstin", "lines"] as const;
const FILL_LABELS: Record<(typeof FILLED)[number], string> = { vendor: "Vendor", spentOn: "Date", total: "Total", tax: "Tax", paymentMethod: "Payment method", currency: "Currency", invoiceNumber: "Invoice number", gstin: "GSTIN", lines: "Items" };

export interface ExpensePayload {
  vendor: string;
  spentOn: string;
  category: ExpenseCategory;
  paymentMethod: ExpensePaymentMethod;
  currency: (typeof EXPENSE_CURRENCIES)[number];
  totalPaise: number;
  taxPaise: number;
  notes: string | null;
  invoiceNumber: string | null;
  gstin: string | null;
  lines: { id?: string; name: string; quantity: string | null; unitPricePaise: number | null; amountPaise: number }[];
  acknowledgeTotalMismatch: boolean;
  allowDuplicate: boolean;
}

export function ExpenseForm({ initial, scan, saving, error, submitLabel, onSubmit, onCancel }: {
  initial: ExpenseValues;
  /** The first scan fills `initial`; a later one (a new `id`) fills only what the person has not touched. */
  scan?: ScanFill | null;
  saving: boolean;
  error: unknown;
  submitLabel: string;
  onSubmit: (payload: ExpensePayload) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const [problems, setProblems] = useState<string[]>([]);
  const [ack, setAck] = useState({ mismatch: false, duplicate: false });
  const [flags, setFlags] = useState<ReceiptFieldFlags>(scan?.flags ?? {});
  const [kept, setKept] = useState<string[]>([]);
  const touched = useRef(new Set<Touchable>());
  const filled = useRef(scan?.id ?? 0);
  const set = (patch: Partial<ExpenseValues>) => {
    const keys = Object.keys(patch) as Touchable[];
    keys.forEach((k) => touched.current.add(k));
    setFlags((f) => {
      const next = { ...f };
      for (const k of keys) if (FLAG_KEY[k]) delete next[FLAG_KEY[k]!]; // typing in a field means the person has looked at it
      return next;
    });
    setV((cur) => ({ ...cur, ...patch }));
  };
  const setLine = (key: number, patch: Partial<ExpenseValues["lines"][number]>) => set({ lines: v.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });

  // A newer scan never overwrites what the person typed: those fields stay as they are, and are listed.
  useEffect(() => {
    if (!scan || scan.id === filled.current) return;
    filled.current = scan.id;
    const keptNow: string[] = [];
    const next = { ...v };
    const nextFlags: ReceiptFieldFlags = { ...flags };
    for (const k of FILLED) {
      const changed = JSON.stringify(k === "lines" ? scan.values.lines.map(({ key: _k, ...l }) => l) : scan.values[k]) !== JSON.stringify(k === "lines" ? v.lines.map(({ key: _k, ...l }) => l) : v[k]);
      if (touched.current.has(k)) {
        if (changed && (k === "lines" ? scan.values.lines.length > 0 : String(scan.values[k]).trim() !== "")) keptNow.push(FILL_LABELS[k]);
        continue;
      }
      Object.assign(next, { [k]: scan.values[k] });
      const f = FLAG_KEY[k];
      if (f) scan.flags[f] ? (nextFlags[f] = scan.flags[f]) : delete nextFlags[f];
    }
    setV(next);
    setFlags(nextFlags);
    setKept(keptNow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan?.id]);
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
      currency: v.currency as ExpensePayload["currency"],
      totalPaise: amount(v.total, "the total", true),
      taxPaise: amount(v.tax, "the tax", false),
      notes: v.notes.trim() || null,
      invoiceNumber: v.invoiceNumber.trim() || null,
      gstin: v.gstin.trim().toUpperCase() || null,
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
    if (!v.currency) found.push("Choose the currency");
    const parsed = createExpenseSchema.safeParse(payload);
    if (!parsed.success) for (const issue of parsed.error.issues) if (issue.path[0] !== "totalPaise" && issue.path[0] !== "currency") found.push(issue.path[0] === "lines" ? `Item ${Number(issue.path[1]) + 1}: ${issue.message}` : issue.message);
    setProblems([...new Set(found)]);
    if (!found.length) onSubmit(payload);
  }

  const field = (id: string, label: string, control: ReactNode, flag?: ReceiptFieldFlags[keyof ReceiptFieldFlags]) => (
    <div className="min-w-0">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {control}
      {flag ? (
        <p id={`${id}-flag`} className="mt-1 text-xs font-medium text-warning-800">
          {flag === "MISSING" ? "Not found on the receipt. Please fill this in." : flag === "UNREAD" ? "Could not be read clearly. Please enter it yourself." : "Read with some doubt. Please check it."}
        </p>
      ) : null}
    </div>
  );
  const unit = !v.currency ? "" : v.currency === "INR" ? " (₹)" : ` (${v.currency})`;
  const sign = !v.currency || v.currency === "INR" ? "₹" : v.currency;
  const described = (id: string, flag: ReceiptFieldFlags[keyof ReceiptFieldFlags]) => (flag ? { "aria-describedby": `${id}-flag` } : {});

  return (
    <form noValidate onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("expense-vendor", "Vendor", <input id="expense-vendor" {...described("expense-vendor", flags.vendor)} className={inputClass} value={v.vendor} onChange={(e) => set({ vendor: e.target.value })} />, flags.vendor)}
        {field("expense-date", "Date", <input id="expense-date" type="date" {...described("expense-date", flags.spentOn)} className={inputClass} value={v.spentOn} onChange={(e) => set({ spentOn: e.target.value })} />, flags.spentOn)}
        {field("expense-total", `Total${unit}`, <input id="expense-total" inputMode="decimal" {...described("expense-total", flags.totalPaise)} className={inputClass} value={v.total} onChange={(e) => set({ total: e.target.value })} />, flags.totalPaise)}
        {field("expense-tax", `Tax${unit}`, <input id="expense-tax" inputMode="decimal" {...described("expense-tax", flags.taxPaise)} className={inputClass} value={v.tax} onChange={(e) => set({ tax: e.target.value })} />, flags.taxPaise)}
        {field(
          "expense-currency",
          "Currency",
          <select id="expense-currency" {...described("expense-currency", flags.currency)} className={inputClass} value={v.currency} onChange={(e) => set({ currency: e.target.value })}>
            {v.currency ? null : <option value="">Choose…</option>}
            {EXPENSE_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>,
          flags.currency,
        )}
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
          <select id="expense-method" {...described("expense-method", flags.paymentMethod)} className={inputClass} value={v.paymentMethod} onChange={(e) => set({ paymentMethod: e.target.value as ExpensePaymentMethod })}>
            {EXPENSE_PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {EXPENSE_PAYMENT_LABELS[m]}
              </option>
            ))}
          </select>,
          flags.paymentMethod,
        )}
        {field("expense-invoice", "Invoice number", <input id="expense-invoice" {...described("expense-invoice", flags.invoiceNumber)} className={inputClass} maxLength={40} value={v.invoiceNumber} onChange={(e) => set({ invoiceNumber: e.target.value })} />, flags.invoiceNumber)}
        {field("expense-gstin", "GSTIN", <input id="expense-gstin" {...described("expense-gstin", flags.gstin)} className={inputClass} maxLength={15} value={v.gstin} onChange={(e) => set({ gstin: e.target.value.toUpperCase() })} />, flags.gstin)}
      </div>
      {kept.length ? <Alert tone="info">A new receipt was read, but what you entered was kept for: {kept.join(", ")}.</Alert> : null}
      {field("expense-notes", "Notes", <input id="expense-notes" className={inputClass} maxLength={500} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />)}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-charcoal">Items (optional)</legend>
        {flags.lines === "UNREAD" ? <p className="text-xs font-medium text-warning-800">Some items could not be read clearly and were left out. Please enter them yourself.</p> : flags.lines === "CHECK" ? <p className="text-xs font-medium text-warning-800">Read with some doubt. Please check the items.</p> : null}
        {v.lines.map((l, i) => (
          <div key={l.key} className="grid grid-cols-6 gap-2 rounded-xl border border-line bg-canvas p-2">
            <input aria-label={`Item ${i + 1} name`} placeholder="Item" className={`${inputClass} col-span-6 sm:col-span-2`} disabled={l.stocked} value={l.name} onChange={(e) => setLine(l.key, { name: e.target.value })} />
            <input aria-label={`Item ${i + 1} quantity`} placeholder="Qty" inputMode="decimal" className={`${inputClass} col-span-2 sm:col-span-1`} disabled={l.stocked} value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
            <input aria-label={`Item ${i + 1} unit price`} placeholder={`Rate ${sign}`} inputMode="decimal" className={`${inputClass} col-span-2 sm:col-span-1`} value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} />
            <input aria-label={`Item ${i + 1} amount`} placeholder={`Amount ${sign}`} inputMode="decimal" className={`${inputClass} col-span-2 sm:col-span-1`} disabled={l.stocked} value={l.amount} onChange={(e) => setLine(l.key, { amount: e.target.value })} />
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
          {v.lines.length ? <p className="text-sm text-slate-600">Items: {formatPaise(itemsPaise, v.currency || "INR")}</p> : null}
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
