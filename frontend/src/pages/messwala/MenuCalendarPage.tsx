import { PERMISSIONS, type MenuCalendarMealView, type MenuCalendarResponse } from "@aaharvatika/shared";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { buttonClass, inputClass, linkClass } from "../../components/ui/styles";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { describeDayError } from "../../features/menu-days/day-errors";
import { formatMenuDate, isMenuDate, shiftDate, timeOn } from "../../features/menu-days/day-state";
import { useMenuCalendar } from "../../features/menu-days/menu-days.queries";
import { menuDayPath } from "../../features/menu-days/paths";
import { publicationsPath, publishPath, withdrawPath } from "../../features/publishing/paths";
import { useActiveMealTypes } from "../../features/templates/templates.queries";
import { useMess } from "../../routes/mess-context";
import { templatesPath } from "./TemplatesPage";

const SPANS = [7, 28] as const;
const chip = "inline-block rounded-full px-2 py-0.5 text-xs font-medium";

export function MenuCalendarPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be viewed or changed while a mess is suspended.
      </Alert>
    );
  }
  return <Calendar messId={messId} />;
}

function Calendar({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const fromParam = params.get("from");
  const explicitFrom = fromParam && isMenuDate(fromParam) ? fromParam : null;
  const span = Number(params.get("days")) === 28 ? 28 : 7;
  // With no date in the address the calendar starts at the server's "today" (never the browser clock).
  const clock = useActiveMealTypes(messId, explicitFrom === null);
  const from = explicitFrom ?? clock.data?.businessDate ?? null;
  const range = from ? { from, to: shiftDate(from, span - 1) } : null;
  const calendar = useMenuCalendar(messId, range);

  const go = (next: { from?: string | null; days?: number }) => {
    const p = new URLSearchParams(params);
    if (next.from !== undefined) {
      if (next.from === null) p.delete("from");
      else p.set("from", next.from);
    }
    if (next.days !== undefined) {
      if (next.days === 7) p.delete("days");
      else p.set("days", String(next.days));
    }
    setParams(p);
  };

  const failed = (explicitFrom === null && clock.isError ? clock.error : null) ?? (calendar.isError ? calendar.error : null);
  const retry = () => {
    if (clock.isError) void clock.refetch();
    if (calendar.isError) void calendar.refetch();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Menus"
        description="Each day follows the default template unless you change it for that day. Open a date to change its meals."
        actions={
          <nav aria-label="Publishing" className="flex flex-wrap gap-2">
            <Link to={`/m/${messId}/menus/share`} className={buttonClass("ghost")}>
              Student link
            </Link>
            <Link to={publicationsPath(messId)} className={buttonClass("ghost")}>
              History
            </Link>
            <Link to={withdrawPath(messId, range?.from, range?.to)} className={buttonClass("secondary")}>
              Withdraw
            </Link>
            <Link to={publishPath(messId, range?.from, range?.to)} className={buttonClass("primary")}>
              Publish menus
            </Link>
          </nav>
        }
      />

      {range ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-2 shadow-card">
          <Button size="sm" variant="ghost" onClick={() => go({ from: shiftDate(range.from, -span) })}>{span === 7 ? "Previous week" : "Previous 4 weeks"}</Button>
          <Button size="sm" onClick={() => go({ from: null })}>
            Today
          </Button>
          <Button size="sm" variant="ghost" onClick={() => go({ from: shiftDate(range.from, span) })}>{span === 7 ? "Next week" : "Next 4 weeks"}</Button>
          <label className="ml-auto flex items-center gap-2 pr-1 text-sm text-slate-600">
            Show
            <select value={span} onChange={(event) => go({ days: Number(event.target.value) })} className={`${inputClass} min-h-9 w-auto py-0 pr-8`}>
              {SPANS.map((s) => (
                <option key={s} value={s}>
                  {s === 7 ? "1 week" : "4 weeks"}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {failed ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load menus">
            {describeDayError(failed).message}
          </Alert>
          <Button onClick={retry}>Try again</Button>
        </div>
      ) : !calendar.data ? (
        <ListSkeleton label="Loading menus…" rows={4} />
      ) : (
        <CalendarTable messId={messId} data={calendar.data} />
      )}
    </div>
  );
}

function CalendarTable({ messId, data }: { messId: string; data: MenuCalendarResponse }) {
  if (data.mealTypes.length === 0) {
    return (
      <Alert tone="info" title="No meal types">
        This mess has no active meal types, so there is nothing to plan.
      </Alert>
    );
  }
  return (
    <div className="space-y-3">
      {data.template ? (
        <p className="text-sm text-slate-600">
          Default template: <span className="font-medium">{data.template.name}</span> (version {data.template.revision})
        </p>
      ) : (
        <Alert tone="info" title="No default template">
          Days show only the changes made for them.{" "}
          <Link to={templatesPath(messId)} className={linkClass}>
            Choose a default template
          </Link>
        </Alert>
      )}
      <div className="overflow-x-auto rounded-lg border border-line bg-white shadow-card">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">Menus by date and meal type</caption>
          <thead className="bg-canvas/70 text-xs uppercase tracking-wider text-slate-600">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">
                Date
              </th>
              {data.mealTypes.map((t) => (
                <th key={t.id} scope="col" className="px-4 py-3 font-semibold">
                  {t.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.days.map((day) => (
              <tr key={day.date} className={`border-t border-line transition-colors hover:bg-canvas/50 ${day.date === data.businessDate ? "bg-brand-50/50" : ""}`}>
                <th scope="row" className="whitespace-nowrap px-4 py-3 align-top font-medium">
                  <Link to={menuDayPath(messId, day.date)} className="font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline">
                    {formatMenuDate(day.date, "short")}
                  </Link>
                  {day.date === data.businessDate ? <span className={`${chip} ml-1 bg-charcoal text-white`}>Today</span> : null}
                </th>
                {day.meals.map((meal) => (
                  <td key={meal.mealTypeId} className="px-4 py-3 align-top">
                    <MealChips meal={meal} date={day.date} timeZone={data.timeZone} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Short status words for one meal on one date. */
export function calendarChips(meal: MenuCalendarMealView, date: string, timeZone: string): Array<{ text: string; tone: string }> {
  const chips: Array<{ text: string; tone: string }> = [];
  if (meal.current) chips.push(meal.current.state === "WITHDRAWN" ? { text: "Withdrawn", tone: "bg-red-50 text-red-800 ring-1 ring-inset ring-red-100" } : { text: `v${meal.current.version}`, tone: "bg-success-50 text-success-800 ring-1 ring-inset ring-success-100" });
  else chips.push({ text: "Not published", tone: "bg-slate-100 text-slate-700" });

  if (meal.phase === null) chips.push({ text: "No service time", tone: "bg-slate-100 text-slate-600" });
  else if (meal.phase === "OPEN" && meal.locksAt) chips.push({ text: `Edits close ${timeOn(meal.locksAt, date, timeZone)}`, tone: "bg-white text-slate-600 ring-1 ring-line" });
  else if (meal.phase === "LOCKED") chips.push({ text: "Final", tone: "bg-charcoal text-white" });
  else if (meal.phase === "IN_SERVICE") chips.push({ text: "In service", tone: "bg-charcoal text-white" });
  else if (meal.phase === "ENDED") chips.push({ text: "Ended", tone: "bg-slate-200 text-slate-600" });

  if (meal.hasOverride) chips.push(meal.served ? { text: "Changed", tone: "bg-brand-50 text-brand-800" } : { text: "Not served", tone: "bg-brand-50 text-brand-800" });
  else if (!meal.served) chips.push({ text: "Nothing planned", tone: "bg-slate-100 text-slate-600" });

  if (meal.pendingChanges) chips.push({ text: "Pending changes", tone: "bg-warning-100 text-warning-900" });
  return chips;
}

function MealChips({ meal, date, timeZone }: { meal: MenuCalendarMealView; date: string; timeZone: string }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {calendarChips(meal, date, timeZone).map((c) => (
        <li key={c.text} className={`${chip} ${c.tone}`}>
          {c.text}
        </li>
      ))}
    </ul>
  );
}
