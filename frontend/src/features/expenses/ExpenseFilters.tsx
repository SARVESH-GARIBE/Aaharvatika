import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from "@aaharvatika/shared";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";

export const EXPENSE_FILTER_DEBOUNCE_MS = 300;

export interface ExpenseFilterValues {
  from?: string | undefined;
  to?: string | undefined;
  category?: string | undefined;
  vendor?: string | undefined;
}

interface Props {
  values: ExpenseFilterValues;
  onChange: (name: keyof ExpenseFilterValues, value: string) => void;
  onClear: () => void;
}

const SHORT: Record<string, string> = { VEGETABLES: "Vegetables", GAS_FUEL: "Gas" };
const chip = (on: boolean) =>
  `min-h-9 rounded-full border px-3.5 text-[0.8125rem] transition-colors ${on ? "border-leaf bg-leaf font-semibold text-white" : "border-[#e7ddd0] bg-white font-medium text-[#5b524a] hover:border-[#d9cbb8] hover:text-charcoal"}`;
const dateClass = "min-h-11 rounded-full border border-[#e7ddd0] bg-white px-4 text-sm text-charcoal focus:border-brand-600 focus:ring-2 focus:ring-brand-100 focus:outline-none";

/**
 * The expense history filters: a shop search (sent after a short pause: one request, not one per keystroke), a date
 * range and category chips. "Clear filters" appears only while something is filtered.
 */
export function ExpenseFilters({ values, onChange, onClear }: Props) {
  const [vendor, setVendor] = useState(values.vendor ?? "");

  useEffect(() => {
    if (vendor.trim() === (values.vendor ?? "")) return;
    const timer = setTimeout(() => onChange("vendor", vendor.trim()), EXPENSE_FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [vendor, values.vendor, onChange]);

  // The address changed under us (Clear filters, back button): follow it.
  useEffect(() => {
    setVendor((current) => (current.trim() === (values.vendor ?? "") ? current : (values.vendor ?? "")));
  }, [values.vendor]);

  const active = Boolean(values.from || values.to || values.category || values.vendor || vendor.trim());

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-60 flex-1">
          <label htmlFor="expense-filter-vendor" className="sr-only">
            Search by shop
          </label>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="pointer-events-none absolute top-1/2 left-4 size-[1.0625rem] -translate-y-1/2 text-[#9a8f84]">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            id="expense-filter-vendor"
            type="search"
            autoComplete="off"
            maxLength={100}
            placeholder="Search by shop"
            className="min-h-12 w-full rounded-full border border-[#e7ddd0] bg-white pr-4 pl-11 text-sm text-charcoal placeholder:text-[#9a8f84] focus:border-brand-600 focus:ring-2 focus:ring-brand-100 focus:outline-none"
            value={vendor}
            onChange={(e) => setVendor(e.target.value)}
          />
        </div>
        <label htmlFor="expense-from" className="flex items-center gap-2 text-[0.8125rem] font-semibold text-[#5b524a]">
          From
          <DateInput id="expense-from" className={dateClass} value={values.from ?? ""} max={values.to || undefined} onChange={(e) => onChange("from", e.target.value)} />
        </label>
        <label htmlFor="expense-to" className="flex items-center gap-2 text-[0.8125rem] font-semibold text-[#5b524a]">
          To
          <DateInput id="expense-to" className={dateClass} value={values.to ?? ""} min={values.from || undefined} onChange={(e) => onChange("to", e.target.value)} />
        </label>
        {active ? (
          <Button size="sm" variant="ghost" onClick={onClear}>
            Clear filters
          </Button>
        ) : null}
      </div>
      <div role="group" aria-label="Category" className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={!values.category} onClick={() => onChange("category", "")} className={chip(!values.category)}>
          All categories
        </button>
        {EXPENSE_CATEGORIES.map((c) => (
          <button key={c} type="button" aria-pressed={values.category === c} onClick={() => onChange("category", values.category === c ? "" : c)} className={chip(values.category === c)}>
            {SHORT[c] ?? EXPENSE_CATEGORY_LABELS[c]}
          </button>
        ))}
      </div>
    </div>
  );
}
