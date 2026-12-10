import { useEffect, useState } from "react";
import { inputClass } from "../../components/ui/styles";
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

const control = inputClass;

interface Props {
  state: ListState;
  onChange: (patch: Partial<ListState>) => void;
}

export function StudentFilters({ state, onChange }: Props) {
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
    <div className="space-y-4 rounded-lg border border-line bg-white p-4 shadow-card">
      <div className="relative">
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
          className={`${control} pl-10`}
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div role="group" aria-label="Show students" className="grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1 ring-1 ring-inset ring-line sm:flex sm:rounded-full">
          {STATUS_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={state.status === option.value}
              // Only active students can be "without a subscription": another status drops that filter.
              onClick={() => onChange(option.value === "active" ? { status: option.value } : { status: option.value, subscription: null })}
              className={`min-h-9 whitespace-nowrap rounded-md px-3.5 text-sm sm:flex-none sm:rounded-full font-medium transition-colors duration-150 sm:flex-none ${
                state.status === option.value ? "bg-white text-brand-700 shadow-card ring-1 ring-brand-100" : "text-slate-600 hover:text-charcoal"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        <label className="flex flex-col text-xs font-medium text-slate-600 sm:w-48">
          WhatsApp
          <select
            value={state.whatsapp ?? ""}
            onChange={(event) => onChange({ whatsapp: event.target.value === "" ? null : (event.target.value as "confirmed" | "unconfirmed") })}
            className={`${control} mt-1.5`}
          >
            <option value="">Any</option>
            <option value="confirmed">Confirmed</option>
            <option value="unconfirmed">Not confirmed</option>
          </select>
        </label>

        <label className="flex flex-col text-xs font-medium text-slate-600 sm:w-56">
          Subscription
          <select
            value={state.subscription ?? ""}
            onChange={(event) => onChange(event.target.value === "none" ? { subscription: "none", status: "active" } : { subscription: null })}
            className={`${control} mt-1.5`}
          >
            <option value="">Any</option>
            <option value="none">Without a subscription today</option>
          </select>
        </label>

        <label className="flex flex-col text-xs font-medium text-slate-600 sm:w-48">
          Sort by
          <select
            value={`${state.sort}:${state.order}`}
            onChange={(event) => {
              const [sort, order] = event.target.value.split(":") as [ListState["sort"], ListState["order"]];
              onChange({ sort, order });
            }}
            className={`${control} mt-1.5`}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4.5 -translate-y-1/2 text-slate-400">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}
