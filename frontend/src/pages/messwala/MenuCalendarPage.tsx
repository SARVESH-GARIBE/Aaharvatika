import { PERMISSIONS, type MenuCalendarMealView, type MenuCalendarResponse } from "@aaharvatika/shared";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { buttonClass, cardClass, inputClass, linkClass } from "../../components/ui/styles";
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
  // Today's menu alone by default; the calendar of other days once a range is in the address ("See other days").
  const browsing = fromParam !== null || params.has("days");
  // With no date in the address the page starts at the server's "today" (never the browser clock).
  const clock = useActiveMealTypes(messId, explicitFrom === null);
  const from = explicitFrom ?? clock.data?.businessDate ?? null;
  const range = from ? { from, to: shiftDate(from, browsing ? span - 1 : 0) } : null;
  const calendar = useMenuCalendar(messId, range);
  // Publishing and withdrawal start from the week ahead when only today is shown.
  const actionRange = range ? (browsing ? range : { from: range.from, to: shiftDate(range.from, 6) }) : null;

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
        actions={
          <nav aria-label="Publishing" className="flex flex-wrap gap-2">
            <Link to={`/m/${messId}/menus/share`} title="Student menu link" className={buttonClass("secondary", "sm")}>
              Link
            </Link>
            <Link to={publicationsPath(messId)} className={buttonClass("secondary", "sm")}>
              History
            </Link>
            <Link to={withdrawPath(messId, actionRange?.from, actionRange?.to)} className={buttonClass("secondary", "sm")}>
              Withdraw
            </Link>
            <Link to={publishPath(messId, actionRange?.from, actionRange?.to)} className={buttonClass("primary", "sm")}>
              Publish menus
            </Link>
          </nav>
        }
      />

      {browsing && range ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white p-2 shadow-card">
          <Button size="sm" variant="ghost" onClick={() => go({ from: shiftDate(range.from, -span) })}>{span === 7 ? "Previous week" : "Previous 4 weeks"}</Button>
          <Button size="sm" onClick={() => go({ from: null })}>
            Today
          </Button>
          <Button size="sm" variant="ghost" onClick={() => go({ from: shiftDate(range.from, span) })}>{span === 7 ? "Next week" : "Next 4 weeks"}</Button>
          <label className="ml-auto flex items-center gap-2 pr-1 text-sm text-slate-600">
            Show
            <select value={span} onChange={(event) => go({ days: Number(event.target.value) })} className={`${inputClass} min-h-9 w-auto py-0`}>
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
        <ListSkeleton label="Loading menus…" rows={browsing ? 4 : 1} />
      ) : browsing ? (
        <CalendarTable messId={messId} data={calendar.data} />
      ) : (
        <TodayMenu messId={messId} data={calendar.data} onBrowse={(today) => go({ from: today })} />
      )}
    </div>
  );
}

/** Published, withdrawn or not yet published: the one fact the Menus page shows per meal. */
export function publicationStatus(meal: MenuCalendarMealView): { text: string; tone: BadgeTone } {
  if (!meal.current) return { text: "Not published", tone: "neutral" };
  return meal.current.state === "WITHDRAWN" ? { text: "Withdrawn", tone: "danger" } : { text: "Published", tone: "success" };
}

/** Today only: the date and whether each meal is published, with a way to the other days. */
function TodayMenu({ messId, data, onBrowse }: { messId: string; data: MenuCalendarResponse; onBrowse: (today: string) => void }) {
  if (data.mealTypes.length === 0) {
    return (
      <Alert tone="info" title="No meal types">
        This mess has no active meal types, so there is nothing to plan.
      </Alert>
    );
  }
  const day = data.days[0];
  const names = new Map(data.mealTypes.map((t) => [t.id, t.name]));
  return (
    <section aria-labelledby="today-menu-heading" className={`${cardClass} p-4 sm:p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="today-menu-heading" className="text-base font-semibold">
          {day ? (
            <Link to={menuDayPath(messId, day.date)} className="transition-colors hover:text-brand-700">
              {formatMenuDate(day.date)}
            </Link>
          ) : null}
        </h2>
        <Button size="sm" onClick={() => onBrowse(data.businessDate)}>
          See other days
        </Button>
      </div>
      {day ? (
        <ul aria-label="Today's meals" className="mt-3 divide-y divide-line">
          {day.meals.map((meal) => {
            const status = publicationStatus(meal);
            return (
              <li key={meal.mealTypeId} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="font-medium">{names.get(meal.mealTypeId) ?? "Meal"}</span>
                <Badge tone={status.tone}>{status.text}</Badge>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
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
      {data.template ? null : (
        <Alert tone="info" title="No default template">
          Days show only the changes made for them.{" "}
          <Link to={templatesPath(messId)} className={linkClass}>
            Choose a default template
          </Link>
        </Alert>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-white shadow-card">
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
