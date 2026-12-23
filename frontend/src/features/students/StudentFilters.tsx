import { useEffect, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "../../components/ui/icons";
import type { ListState } from "./list-state";

export const SEARCH_DEBOUNCE_MS = 300;

const STATUS_OPTIONS: { value: ListState["status"]; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Deactivated" },
  { value: "wrong_number", label: "Wrong number" },
  { value: "all", label: "All" },
];

const SORT_OPTIONS = [
  { value: "name:asc", label: "Name A–Z" },
  { value: "name:desc", label: "Name Z–A" },
  { value: "enrolled:desc", label: "Newest first" },
  { value: "enrolled:asc", label: "Oldest first" },
] as const;

interface Props {
  state: ListState;
  onChange: (patch: Partial<ListState>) => void;
  /** Extra controls at the end of the bar (the page's layout switch). */
  trailing?: ReactNode;
}

export function StudentFilters({ state, onChange, trailing }: Props) {
  // Typing is kept locally and sent on a short pause, so each keystroke is not a request.
  const [text, setText] = useState(state.q);

  useEffect(() => {
    if (text.trim() === state.q) return;
    const timer = setTimeout(() => onChange({ q: text.trim() }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, state.q, onChange]);

  // The address bar changed under us (Clear filters, back button): follow it.
  useEffect(() => {
    setText((current) => (current.trim() === state.q ? current : state.q));
  }, [state.q]);

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <div className="relative min-w-0 flex-[1_1_20rem]">
        <SearchGlyph />
        <label htmlFor="student-search" className="sr-only">
          Search students by name or phone number
        </label>
        <input
          id="student-search"
          type="search"
          value={text}
          maxLength={100}
          autoComplete="off"
          placeholder="Search by name or phone number"
          onChange={(event) => setText(event.target.value)}
          className="block min-h-12 w-full rounded-full border border-[#e7ddd0] bg-white pr-4 pl-11 text-[0.9375rem] text-charcoal transition-[border-color,box-shadow] duration-150 placeholder:text-stone-400 hover:border-[#d6c8b5] focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-100"
        />
      </div>

      <div role="group" aria-label="Show students" className="flex flex-wrap gap-0.5 rounded-full bg-[#f3ece2] p-1">
        {STATUS_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={state.status === option.value}
            // Only active students can be "without a subscription": another status drops that filter.
            onClick={() => onChange(option.value === "active" ? { status: option.value } : { status: option.value, subscription: null })}
            className={`min-h-10 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors duration-150 ${
              state.status === option.value ? "bg-white font-semibold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "text-[#6b6158] hover:text-charcoal"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      <PillSelect
        label="WhatsApp"
        value={state.whatsapp ?? ""}
        onChange={(value) => onChange({ whatsapp: value === "" ? null : (value as "confirmed" | "unconfirmed") })}
        options={[
          { value: "", label: "Any" },
          { value: "confirmed", label: "Confirmed" },
          { value: "unconfirmed", label: "Not confirmed" },
        ]}
      />
      <PillSelect
        label="Subscription"
        value={state.subscription ?? ""}
        onChange={(value) => onChange(value === "none" ? { subscription: "none", status: "active" } : { subscription: null })}
        options={[
          { value: "", label: "Any" },
          { value: "none", label: "Without a subscription today" },
        ]}
      />
      <PillSelect
        label="Sort by"
        value={`${state.sort}:${state.order}`}
        onChange={(value) => {
          const [sort, order] = value.split(":") as [ListState["sort"], ListState["order"]];
          onChange({ sort, order });
        }}
        options={SORT_OPTIONS}
      />

      {trailing}
    </div>
  );
}

/** A select inside a rounded pill: the label stays visible to the left of the chosen value. */
function PillSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: readonly { value: string; label: string }[] }) {
  return (
    <label className="relative inline-flex min-h-12 items-center gap-2 rounded-full border border-[#e7ddd0] bg-white pl-4 text-sm focus-within:ring-2 focus-within:ring-brand-200">
      <span className="whitespace-nowrap text-[#6b6158]">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-12 max-w-56 cursor-pointer appearance-none truncate rounded-full bg-transparent pr-9 font-semibold text-charcoal focus:outline-none"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-3.5 size-4 text-[#6b6158]" />
    </label>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-[1.125rem] -translate-y-1/2 text-slate-400">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}
