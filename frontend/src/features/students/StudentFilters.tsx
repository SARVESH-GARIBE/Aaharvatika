import { useEffect, useState } from "react";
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

const control = "min-h-10 rounded-md border border-slate-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-emerald-700";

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
    <div className="space-y-3">
      <div>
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
          className={`${control} w-full`}
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div role="group" aria-label="Show students" className="flex overflow-hidden rounded-md border border-slate-300 bg-white">
          {STATUS_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={state.status === option.value}
              onClick={() => onChange({ status: option.value })}
              className={`min-h-10 flex-1 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700 sm:flex-none ${
                state.status === option.value ? "bg-emerald-700 text-white" : "text-slate-700 hover:bg-slate-50"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        <label className="flex flex-col text-xs font-medium text-slate-600">
          WhatsApp
          <select
            value={state.whatsapp ?? ""}
            onChange={(event) => onChange({ whatsapp: event.target.value === "" ? null : (event.target.value as "confirmed" | "unconfirmed") })}
            className={`${control} mt-1`}
          >
            <option value="">Any</option>
            <option value="confirmed">Confirmed</option>
            <option value="unconfirmed">Not confirmed</option>
          </select>
        </label>

        <label className="flex flex-col text-xs font-medium text-slate-600">
          Sort by
          <select
            value={`${state.sort}:${state.order}`}
            onChange={(event) => {
              const [sort, order] = event.target.value.split(":") as [ListState["sort"], ListState["order"]];
              onChange({ sort, order });
            }}
            className={`${control} mt-1`}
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
