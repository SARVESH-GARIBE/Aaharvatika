import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from "@aaharvatika/shared";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { cardClass, inputClass, labelClass } from "../../components/ui/styles";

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

/**
 * The expense history filters. Dates use the app's one date field; the vendor text is sent after a short pause
 * (one request, not one per keystroke); "Clear filters" appears only while something is filtered.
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
    <div className={`${cardClass} p-4`}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div>
          <label htmlFor="expense-from" className={labelClass}>
            From
          </label>
          <DateInput id="expense-from" className={inputClass} value={values.from ?? ""} max={values.to || undefined} onChange={(e) => onChange("from", e.target.value)} />
        </div>
        <div>
          <label htmlFor="expense-to" className={labelClass}>
            To
          </label>
          <DateInput id="expense-to" className={inputClass} value={values.to ?? ""} min={values.from || undefined} onChange={(e) => onChange("to", e.target.value)} />
        </div>
        <div>
          <label htmlFor="expense-filter-category" className={labelClass}>
            Category
          </label>
          <select id="expense-filter-category" className={inputClass} value={values.category ?? ""} onChange={(e) => onChange("category", e.target.value)}>
            <option value="">All</option>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {EXPENSE_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="expense-filter-vendor" className={labelClass}>
            Vendor
          </label>
          <input id="expense-filter-vendor" type="search" autoComplete="off" maxLength={100} placeholder="Search vendors" className={inputClass} value={vendor} onChange={(e) => setVendor(e.target.value)} />
        </div>
      </div>
      {active ? (
        <div className="mt-3 flex justify-end">
          <Button size="xs" variant="ghost" onClick={onClear}>
            Clear filters
          </Button>
        </div>
      ) : null}
    </div>
  );
}
