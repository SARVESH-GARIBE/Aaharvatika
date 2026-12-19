import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDownIcon } from "./icons";
import { inputClass } from "./styles";

export interface SelectOption {
  value: string;
  label: string;
}

interface Props {
  /** Put the same id on the visible <label htmlFor>. */
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (string | SelectOption)[];
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Shown when the search matches nothing. */
  emptyText?: string;
}

const normalise = (o: string | SelectOption): SelectOption => (typeof o === "string" ? { value: o, label: o } : o);

/**
 * A select you can type into: the list narrows as you type. It follows the ARIA combobox pattern
 * (input + listbox): ↑ ↓ move, Enter chooses, Escape closes, Home/End jump. Use it for long lists; short
 * lists are better served by a native <select>.
 */
export function SearchableSelect({ id, value, onChange, options, placeholder = "Select…", invalid, disabled, emptyText = "No matches" }: Props) {
  const items = useMemo(() => options.map(normalise), [options]);
  const selected = items.find((o) => o.value === value) ?? null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((o) => o.label.toLowerCase().includes(q)) : items;
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    function away(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) close();
    }
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Keep the highlighted option in view while arrowing through a long list.
  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  function close() {
    setOpen(false);
    setQuery("");
  }

  function openList() {
    if (disabled) return;
    setOpen(true);
    setActive(Math.max(0, items.findIndex((o) => o.value === value)));
  }

  function choose(option: SelectOption) {
    onChange(option.value);
    close();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) return openList();
      if (shown.length === 0) return;
      setActive((i) => (event.key === "ArrowDown" ? (i + 1) % shown.length : (i - 1 + shown.length) % shown.length));
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActive(Math.max(0, shown.length - 1));
    } else if (event.key === "Enter" && open) {
      event.preventDefault(); // never submits the surrounding form
      const option = shown[active];
      if (option) choose(option);
    } else if (event.key === "Escape" && open) {
      event.stopPropagation(); // closes the list, not the dialog around it
      close();
    } else if (event.key === "Tab") {
      close();
    }
  }

  return (
    <div ref={root} className="relative" data-popover-open={open ? "" : undefined}>
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        aria-invalid={invalid ? true : undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder={open ? "Type to search" : placeholder}
        value={open ? query : (selected?.label ?? "")}
        onFocus={openList}
        onClick={openList}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          if (!open) setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className={`${inputClass} pr-10`}
      />
      <ChevronDownIcon aria-hidden="true" className={`pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-500 transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      {open ? (
        <ul ref={list} id={listId} role="listbox" className="absolute z-30 mt-1.5 max-h-60 w-full animate-fade-in overflow-y-auto rounded-xl border border-line bg-white p-1 shadow-raised">
          {shown.length === 0 ? (
            <li role="presentation" className="px-3 py-2 text-sm text-slate-500">
              {emptyText}
            </li>
          ) : (
            shown.map((option, index) => (
              <li
                key={option.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={option.value === value}
                // mousedown, not click: the input would blur (and close the list) before a click lands.
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(option);
                }}
                onMouseMove={() => setActive(index)}
                className={`cursor-pointer rounded-lg px-3 py-2 text-sm ${index === active ? "bg-brand-50 text-brand-800" : "text-charcoal"} ${option.value === value ? "font-semibold" : ""}`}
              >
                {option.label}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
