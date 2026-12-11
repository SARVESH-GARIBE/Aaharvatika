import { useEffect, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type RefObject } from "react";
import { CalendarIcon } from "./icons";

/**
 * The one date (and month) field of the app. The real <input type="date|month"> stays underneath, so labels,
 * typing, min/max, form values and every existing onChange keep working unchanged; only the browser's calendar
 * popup is replaced by one consistent, keyboard-friendly calendar. Choosing a day writes the value into the input
 * and fires the same input event typing would.
 */
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { type?: "date" | "month" };

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const monthIso = (y: number, m: number) => `${y}-${pad(m + 1)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

function localToday(): string {
  const d = new Date();
  return iso(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Year and month (0-based) of a YYYY-MM-DD or YYYY-MM value, if it is one. */
function parse(value: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]) - 1, d: Number(match[3] ?? 1) };
}

/** Writes a value into a React-controlled input the way the browser would, so its onChange runs. */
function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function DateInput({ type = "date", className = "", disabled, min, max, ...rest }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const value = typeof rest.value === "string" ? rest.value : "";
  const label = type === "month" ? "Choose month" : "Choose date";

  return (
    <div className={/\bw-auto\b/.test(className) ? "relative inline-block" : "relative"} data-popover-open={open || undefined}>
      <input
        ref={input}
        type={type}
        disabled={disabled}
        min={min}
        max={max}
        {...rest}
        className={`${className} date-input pr-11`}
      />
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-slate-400 transition-colors duration-150 hover:bg-charcoal/5 hover:text-brand-600 disabled:pointer-events-none disabled:opacity-50 aria-expanded:bg-brand-50 aria-expanded:text-brand-600"
      >
        <CalendarIcon className="size-[1.05rem]" />
      </button>
      {open ? (
        <CalendarPopover
          id={popoverId}
          anchor={input}
          mode={type}
          value={value}
          min={typeof min === "string" ? min : undefined}
          max={typeof max === "string" ? max : undefined}
          onPick={(v) => {
            if (input.current) setNativeValue(input.current, v);
            setOpen(false);
            input.current?.focus();
          }}
          onClose={() => {
            setOpen(false);
            input.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function CalendarPopover({
  id,
  anchor,
  mode,
  value,
  min,
  max,
  onPick,
  onClose,
}: {
  id: string;
  anchor: RefObject<HTMLInputElement | null>;
  mode: "date" | "month";
  value: string;
  min: string | undefined;
  max: string | undefined;
  onPick: (value: string) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const today = localToday();
  const start = parse(value) ?? parse(max && today > max ? max : min && today < min ? min : today) ?? { y: 2026, m: 0, d: 1 };
  const [view, setView] = useState({ y: start.y, m: start.m });
  // The day (or month) holding keyboard focus.
  const [focus, setFocus] = useState(mode === "month" ? monthIso(start.y, start.m) : iso(start.y, start.m, start.d));
  const [place, setPlace] = useState<{ top: number; left: number; up: boolean } | null>(null);

  // Below the field, or above it when there is no room; never past the viewport's edges.
  useLayoutEffect(() => {
    const field = anchor.current?.getBoundingClientRect();
    const box = panel.current?.getBoundingClientRect();
    if (!field || !box) return;
    const gap = 6;
    const up = field.bottom + gap + box.height > window.innerHeight && field.top - gap - box.height > 0;
    const left = Math.max(8, Math.min(field.right - box.width, window.innerWidth - box.width - 8));
    setPlace({ top: up ? field.top - gap - box.height : field.bottom + gap, left, up });
  }, [anchor, view]);

  // Clicking elsewhere closes it; so does scrolling the page under it.
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.parentElement?.contains(target)) onClose();
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [anchor, onClose]);

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(`[data-key="${focus}"]`)?.focus();
  }, [focus, view]);

  const outOfRange = (v: string) => (min !== undefined && v < (mode === "month" ? min.slice(0, 7) : min)) || (max !== undefined && v > (mode === "month" ? max.slice(0, 7) : max));

  /** Moves keyboard focus by days (or, in month mode, by months); `unit: "month"` jumps whole months in day mode. */
  function move(by: number, unit: "day" | "month") {
    const f = parse(focus);
    if (!f) return;
    if (mode === "month" || unit === "month") {
      const date = new Date(Date.UTC(f.y, f.m + by, 1));
      const y = date.getUTCFullYear();
      const m = date.getUTCMonth();
      setView({ y, m });
      setFocus(mode === "month" ? monthIso(y, m) : iso(y, m, Math.min(f.d, daysIn(y, m))));
      return;
    }
    const date = new Date(Date.UTC(f.y, f.m, f.d + by));
    setView({ y: date.getUTCFullYear(), m: date.getUTCMonth() });
    setFocus(iso(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  }

  function onKeyDown(event: KeyboardEvent) {
    const step = mode === "month" ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 } : { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const by = step[event.key as keyof typeof step];
    if (by !== undefined) {
      event.preventDefault();
      move(by, "day");
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      move(event.key === "PageUp" ? (mode === "month" ? -12 : -1) : mode === "month" ? 12 : 1, "month");
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }

  const shift = (by: number) => {
    const date = new Date(Date.UTC(view.y + (mode === "month" ? by : 0), view.m + (mode === "month" ? 0 : by), 1));
    setView({ y: date.getUTCFullYear(), m: date.getUTCMonth() });
  };

  const title = mode === "month" ? String(view.y) : new Date(Date.UTC(view.y, view.m, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const cell = (selected: boolean, isToday: boolean) =>
    `grid place-items-center rounded-full text-sm transition-colors duration-150 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-1 ${
      selected ? "bg-brand-600 font-semibold text-white hover:bg-brand-700" : isToday ? "font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-50" : "text-charcoal hover:bg-canvas"
    }`;

  return (
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-label={mode === "month" ? "Choose month" : "Choose date"}
      onKeyDown={onKeyDown}
      style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, visibility: "hidden" }}
      className={`fixed z-[70] w-[17.5rem] max-w-[calc(100vw-1rem)] rounded-2xl border border-line bg-white p-3 shadow-raised ${place ? (place.up ? "animate-fade-in" : "animate-dialog-in") : ""}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <button type="button" aria-label={mode === "month" ? "Previous year" : "Previous month"} onClick={() => shift(-1)} className="grid size-8 place-items-center rounded-full text-slate-500 transition-colors hover:bg-canvas hover:text-charcoal">
          <Chevron dir="left" />
        </button>
        <p aria-live="polite" className="text-sm font-semibold text-charcoal">
          {title}
        </p>
        <button type="button" aria-label={mode === "month" ? "Next year" : "Next month"} onClick={() => shift(1)} className="grid size-8 place-items-center rounded-full text-slate-500 transition-colors hover:bg-canvas hover:text-charcoal">
          <Chevron dir="right" />
        </button>
      </div>

      {mode === "month" ? (
        <div role="grid" aria-label={title} className="grid grid-cols-3 gap-1">
          {MONTHS.map((name, m) => {
            const key = monthIso(view.y, m);
            return (
              <button
                key={key}
                type="button"
                data-key={key}
                tabIndex={key === focus ? 0 : -1}
                aria-label={new Date(Date.UTC(view.y, m, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })}
                aria-pressed={key === value}
                disabled={outOfRange(key)}
                onClick={() => onPick(key)}
                className={`${cell(key === value, key === today.slice(0, 7))} h-10`}
              >
                {name}
              </button>
            );
          })}
        </div>
      ) : (
        <div role="grid" aria-label={title}>
          <div className="mb-1 grid grid-cols-7 text-center text-[0.7rem] font-medium text-slate-400">
            {WEEKDAYS.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {Array.from({ length: (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7 }, (_, i) => (
              <span key={`blank-${i}`} />
            ))}
            {Array.from({ length: daysIn(view.y, view.m) }, (_, i) => {
              const key = iso(view.y, view.m, i + 1);
              return (
                <button
                  key={key}
                  type="button"
                  data-key={key}
                  tabIndex={key === focus ? 0 : -1}
                  aria-label={new Date(`${key}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}
                  aria-pressed={key === value}
                  disabled={outOfRange(key)}
                  onClick={() => onPick(key)}
                  className={`${cell(key === value, key === today)} aspect-square`}
                >
                  {i + 1}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-2 flex justify-end border-t border-line pt-2">
        <button
          type="button"
          disabled={outOfRange(mode === "month" ? today.slice(0, 7) : today)}
          onClick={() => onPick(mode === "month" ? today.slice(0, 7) : today)}
          className="rounded-full px-3 py-1 text-xs font-medium text-brand-700 transition-colors hover:bg-brand-50 disabled:text-slate-300 disabled:hover:bg-transparent"
        >
          {mode === "month" ? "This month" : "Today"}
        </button>
      </div>
    </div>
  );
}

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-4">
      <path d={dir === "left" ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
    </svg>
  );
}
