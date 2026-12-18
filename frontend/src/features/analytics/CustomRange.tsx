import { ANALYTICS_LIMITS } from "@aaharvatika/shared";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { cardClass, fieldErrorClass, inputClass, labelClass } from "../../components/ui/styles";

const dayMs = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs) + 1;

/** The same rules the server enforces (shared limits), so a bad range is explained before it is sent. */
export function validateRange(from: string, to: string, today: string): string | null {
  if (!from || !to) return "Choose both dates.";
  if (from > to) return "The start date must not be after the end date.";
  if (to > today) return "The end date cannot be after today.";
  if (days(from, to) > ANALYTICS_LIMITS.maxDays) return `Choose at most ${ANALYTICS_LIMITS.maxDays} days.`;
  return null;
}

interface Props {
  /** The range now on screen. */
  from: string;
  to: string;
  /** The mess's today (server business date): nothing later can be asked for. */
  today: string;
  onApply: (range: { from: string; to: string }) => void;
}

/** Any period up to a year ending today. The server picks day, week or month buckets for it. */
export function CustomRange({ from, to, today, onApply }: Props) {
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  // A preset (or the address) changed the range: show it.
  useEffect(() => {
    setStart(from);
    setEnd(to);
  }, [from, to]);

  const problem = validateRange(start, end, today);
  const unchanged = start === from && end === to;
  return (
    <form
      aria-label="Custom date range"
      className={`${cardClass} flex flex-wrap items-end gap-3 p-3 sm:p-4`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!problem && !unchanged) onApply({ from: start, to: end });
      }}
    >
      <div className="w-40">
        <label htmlFor="range-from" className={labelClass}>
          From
        </label>
        <DateInput id="range-from" className={inputClass} value={start} max={end || today} onChange={(e) => setStart(e.target.value)} />
      </div>
      <div className="w-40">
        <label htmlFor="range-to" className={labelClass}>
          To
        </label>
        <DateInput id="range-to" className={inputClass} value={end} min={start || undefined} max={today} onChange={(e) => setEnd(e.target.value)} />
      </div>
      <Button type="submit" size="sm" disabled={Boolean(problem) || unchanged}>
        Apply range
      </Button>
      {problem && !(unchanged && !start && !end) ? (
        <p role="alert" className={`${fieldErrorClass} w-full sm:mt-0 sm:w-auto sm:self-center`}>
          {problem}
        </p>
      ) : null}
    </form>
  );
}
