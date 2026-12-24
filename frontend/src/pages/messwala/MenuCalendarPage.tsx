import { PERMISSIONS, type MenuCalendarMealView, type MenuCalendarResponse, type TodayMealView, type TodayResponse } from "@aaharvatika/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ArrowRightIcon, CalendarIcon, HistoryIcon, LinkIcon, SendIcon, UndoIcon } from "../../components/ui/icons";
import { buttonClass, linkClass } from "../../components/ui/styles";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { describeDayError } from "../../features/menu-days/day-errors";
import { formatMenuDate, formatTimeIn, isMenuDate, shiftDate, timeOn } from "../../features/menu-days/day-state";
import { useMenuCalendar } from "../../features/menu-days/menu-days.queries";
import { menuDayPath } from "../../features/menu-days/paths";
import { publicationsPath, publishPath, withdrawPath } from "../../features/publishing/paths";
import { useActiveMealTypes } from "../../features/templates/templates.queries";
import { useMessToday } from "../../features/today/today.queries";
import { mealPhoto } from "../../lib/images";
import { useMess } from "../../routes/mess-context";
import { templatesPath } from "./TemplatesPage";

const SPANS = [7, 28] as const;
const CARD = "rounded-[1.75rem] border border-[#efe6da] bg-white";
const H2 = "font-display text-2xl font-semibold text-charcoal";
const OUTLINE_BUTTON = `${buttonClass("secondary")} gap-2`;

export function MenuCalendarPage() {
  const { membership } = useMess();
  const { messId, messName, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be viewed or changed while a mess is suspended.
      </Alert>
    );
  }
  return <Calendar messId={messId} messName={messName} />;
}

function Calendar({ messId, messName }: { messId: string; messName: string }) {
  const [params, setParams] = useSearchParams();
  const fromParam = params.get("from");
  const explicitFrom = fromParam && isMenuDate(fromParam) ? fromParam : null;
  const span = Number(params.get("days")) === 28 ? 28 : 7;
  // With no date in the address the planner starts at the server's "today" (never the browser clock).
  const clock = useActiveMealTypes(messId, explicitFrom === null);
  const from = explicitFrom ?? clock.data?.businessDate ?? null;
  const range = from ? { from, to: shiftDate(from, span - 1) } : null;
  const calendar = useMenuCalendar(messId, range);
  const today = useMessToday(messId);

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
  const data = calendar.data;
  const noMealTypes = data?.mealTypes.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-2.5">
        <div className="mr-auto min-w-0">
          <p className="truncate text-[0.8125rem] font-semibold text-brand-700">{messName}</p>
          <h1 className="mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-charcoal">Menus</h1>
        </div>
        <nav aria-label="Publishing" className="flex flex-wrap gap-2">
          <Link to={`/m/${messId}/menus/share`} className={OUTLINE_BUTTON}>
            <LinkIcon className="size-[1.0625rem]" />
            Student link
          </Link>
          <Link to={publicationsPath(messId)} className={OUTLINE_BUTTON}>
            <HistoryIcon className="size-[1.0625rem]" />
            History
          </Link>
          <Link to={withdrawPath(messId, range?.from, range?.to)} className={OUTLINE_BUTTON}>
            <UndoIcon className="size-[1.0625rem]" />
            Withdraw
          </Link>
          <Link to={publishPath(messId, range?.from, range?.to)} className={`${buttonClass("primary")} gap-2`}>
            <SendIcon className="size-[1.0625rem]" />
            Publish menus
          </Link>
        </nav>
      </div>

      {failed ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load menus">
            {describeDayError(failed).message}
          </Alert>
          <Button onClick={retry}>Try again</Button>
        </div>
      ) : !data || !range ? (
        <ListSkeleton label="Loading menus…" rows={4} />
      ) : noMealTypes ? (
        <Alert tone="info" title="No meal types">
          This mess has no active meal types, so there is nothing to plan.
        </Alert>
      ) : (
        <>
          <PublishSummary messId={messId} data={data} range={range} span={span} />
          <TodayMeals messId={messId} today={today} calendar={data} />
          <Planner messId={messId} data={data} range={range} span={span} go={go} />
        </>
      )}
    </div>
  );
}

/** "Day month" for a range label: "7 – 13 Dec", or "28 Dec – 3 Jan" across months. */
function rangeLabel(from: string, to: string): string {
  const fmt = (date: string, month: boolean) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", ...(month ? { month: "short" } : {}) });
  return from.slice(0, 7) === to.slice(0, 7) ? `${fmt(from, false)} – ${fmt(to, true)}` : `${fmt(from, true)} – ${fmt(to, true)}`;
}

/** The green banner: how much of what is still ahead in this range is published, and a way to publish the rest. */
function PublishSummary({ messId, data, range, span }: { messId: string; data: MenuCalendarResponse; range: { from: string; to: string }; span: number }) {
  const ahead = data.days.filter((d) => d.date >= data.businessDate).flatMap((d) => d.meals.filter((m) => m.served));
  if (ahead.length === 0) return null;
  const published = ahead.filter((m) => m.current?.state === "PUBLISHED");
  const notYet = ahead.length - published.length;
  const changed = published.filter((m) => m.pendingChanges).length;
  const start = range.from > data.businessDate ? range.from : data.businessDate;
  const title = range.from === data.businessDate ? (span === 7 ? "Next 7 days" : "Next 4 weeks") : "Coming up";
  const pct = Math.round((published.length / ahead.length) * 100);

  return (
    <section aria-label="Publishing progress" className="flex flex-wrap items-center gap-x-7 gap-y-4 rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
      <div className="min-w-0 flex-[1_1_17.5rem]">
        <p className="text-[0.8125rem] font-semibold text-[#e3efe0]">
          {title} · {rangeLabel(start, range.to)}
        </p>
        <p className="mt-1.5 font-display text-[1.875rem] leading-tight font-semibold">
          {published.length} of {ahead.length} meals published
        </p>
        <div aria-hidden="true" className="mt-3.5 h-2 overflow-hidden rounded-full bg-white/20">
          <div className="h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
        </div>
      </div>
      {notYet > 0 || changed > 0 ? (
        <>
          <ul className="flex flex-wrap gap-2.5 text-[0.8125rem]">
            {notYet > 0 ? (
              <li className="rounded-full bg-white/12 px-3.5 py-2">
                <b>{notYet}</b> not published yet
              </li>
            ) : null}
            {changed > 0 ? (
              <li className="rounded-full bg-white/12 px-3.5 py-2">
                <b>{changed}</b> with changes to publish
              </li>
            ) : null}
          </ul>
          <Link to={publishPath(messId, start, range.to)} className="inline-flex min-h-[2.875rem] items-center gap-2 rounded-full bg-cream px-5 text-sm font-bold text-leaf-dark transition-colors hover:bg-white">
            Publish the rest
            <ArrowRightIcon className="size-4" />
          </Link>
        </>
      ) : (
        <span className="rounded-full bg-white/12 px-4 py-2 text-sm font-semibold">Everything is published</span>
      )}
    </section>
  );
}

/** The meal's place in the day, for the badge on its photo. */
function stageOf(meal: TodayMealView, timeZone: string): { text: string; dot: string; ink: string } {
  if (meal.closed) return { text: "Closed", dot: "bg-stone-400", ink: "text-[#5b524a]" };
  if (!meal.service) return { text: "No service time", dot: "bg-stone-400", ink: "text-[#5b524a]" };
  switch (meal.service.phase) {
    case "OPEN":
      return { text: `Edits close ${formatTimeIn(meal.service.locksAt, timeZone)}`, dot: "bg-[#d99a2b]", ink: "text-[#845a15]" };
    case "LOCKED":
      return { text: "Final", dot: "bg-charcoal", ink: "text-charcoal" };
    case "IN_SERVICE":
      return { text: "Serving now", dot: "bg-brand-600", ink: "text-brand-700" };
    case "ENDED":
      return { text: "Ended", dot: "bg-stone-400", ink: "text-[#5b524a]" };
  }
}

/** Today's meals as photo cards with the dishes students see (from the Today read). */
function TodayMeals({ messId, today, calendar }: { messId: string; today: UseQueryResult<TodayResponse>; calendar: MenuCalendarResponse }) {
  const data = today.data;
  // Unpublished edits are only known to the calendar, and only when it covers today.
  const pending = new Map((calendar.days.find((d) => d.date === data?.date)?.meals ?? []).map((m) => [m.mealTypeId, m.pendingChanges]));

  return (
    <section aria-labelledby="menus-today-heading" className="space-y-3.5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 id="menus-today-heading" className={H2}>
          Today
        </h2>
        {data ? <span className="text-sm text-[#6b6158]">{formatMenuDate(data.date)}</span> : null}
      </div>
      {today.isPending ? (
        <ListSkeleton label="Loading today's meals…" rows={1} />
      ) : today.isError || !data ? (
        <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 p-5 text-sm text-[#5b524a]`}>
          Today's meals could not be loaded.
          <Button size="sm" onClick={() => void today.refetch()}>
            Reload today
          </Button>
        </div>
      ) : data.meals.length === 0 ? (
        <p className="text-sm text-[#5b524a]">No meals today.</p>
      ) : (
        <ul aria-label="Today's meals" className="grid grid-cols-[repeat(auto-fit,minmax(17.5rem,1fr))] gap-4">
          {data.meals.map((meal) => {
            const stage = stageOf(meal, data.timeZone);
            const photo = mealPhoto(meal.name);
            const changed = meal.menu !== null && pending.get(meal.mealTypeId) === true;
            const editable = !meal.closed && (!meal.service || meal.service.phase === "OPEN");
            return (
              <li key={meal.mealTypeId} className={`${CARD} flex flex-col overflow-hidden transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_18px_30px_-24px_rgba(37,37,37,0.45)]`}>
                <div className="relative h-36 bg-brand-50">
                  {photo ? <img src={photo} alt="" className="size-full object-cover" /> : <CalendarIcon className="absolute inset-0 m-auto size-10 text-brand-300" />}
                  <span className={`absolute top-3.5 left-3.5 inline-flex items-center gap-1.5 rounded-full bg-white/92 px-3 py-1 text-xs font-bold ${stage.ink}`}>
                    <span aria-hidden="true" className={`size-[0.4375rem] rounded-full ${stage.dot}`} />
                    {stage.text}
                  </span>
                </div>
                <div className="flex flex-1 flex-col gap-3 p-5 pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-lg font-bold text-charcoal">{meal.name}</h3>
                    {meal.closed ? null : meal.menu === null ? (
                      <span className="rounded-full px-2.5 py-1 text-xs font-semibold text-[#5b524a] ring-1 ring-[#d6cdc1] ring-inset">Not published</span>
                    ) : changed ? (
                      <span className="rounded-full bg-[#fdf6e9] px-2.5 py-1 text-xs font-semibold text-[#845a15]">Changes to publish</span>
                    ) : (
                      <span className="rounded-full bg-[#ebf6f0] px-2.5 py-1 text-xs font-semibold text-[#1f6a49]">Published · v{meal.menu.version}</span>
                    )}
                  </div>
                  {meal.closed ? (
                    <p className="text-sm text-[#5b524a]">Closed today{meal.closure?.reason ? `: ${meal.closure.reason}` : "."}</p>
                  ) : meal.menu && meal.menu.items.length > 0 ? (
                    <ul aria-label={`${meal.name} dishes`} className="flex flex-wrap gap-1.5">
                      {meal.menu.items.map((item) => (
                        <li key={item.id} className="rounded-full border border-[#f0e6d8] bg-cream px-3 py-1 text-[0.8125rem] text-[#4a423b]">
                          {item.name}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-[#5b524a]">{meal.menu ? "Published with no dishes listed." : "Students cannot see this menu yet."}</p>
                  )}
                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-[#f3ece2] pt-3">
                    <span className="text-xs text-[#6b6158]">
                      {meal.service ? `Served ${formatTimeIn(meal.service.startsAt, data.timeZone)}–${formatTimeIn(meal.service.endsAt, data.timeZone)}` : ""}
                    </span>
                    <Link to={menuDayPath(messId, data.date)} className="text-[0.8125rem] font-bold text-brand-700 hover:underline">
                      {editable ? "Edit menu" : "View"} <span aria-hidden="true">→</span>
                      <span className="sr-only"> for {meal.name}</span>
                    </Link>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

type Tone = "published" | "changed" | "none" | "withdrawn" | "off";

const TONES: Record<Tone, { cell: string; ink: string; dot: string }> = {
  published: { cell: "border-[#d7ecdf] bg-[#f4faf6]", ink: "text-[#1f6a49]", dot: "bg-[#2f8a5b]" },
  changed: { cell: "border-[#f1dfb8] bg-[#fdf8ee]", ink: "text-[#845a15]", dot: "bg-[#d99a2b]" },
  none: { cell: "border-[#e7ddd0] bg-white", ink: "text-[#5b524a]", dot: "bg-white ring-[1.5px] ring-stone-400 ring-inset" },
  withdrawn: { cell: "border-[#f2d3ca] bg-[#fdf4f1]", ink: "text-brand-700", dot: "bg-brand-600" },
  off: { cell: "border-[#ece3d6] bg-[#f7f3ee]", ink: "text-[#5b524a]", dot: "bg-stone-300" },
};

/** One meal on one date: its publication state in a word, then the details. */
export function mealCell(meal: MenuCalendarMealView, date: string, timeZone: string): { label: string; note: string; tone: Tone } {
  const notes: string[] = [];
  if (meal.phase === null) notes.push("No service time");
  else if (meal.phase === "OPEN" && meal.locksAt) notes.push(`Edits close ${timeOn(meal.locksAt, date, timeZone)}`);
  else if (meal.phase === "LOCKED") notes.push("Final");
  else if (meal.phase === "IN_SERVICE") notes.push("In service");
  else if (meal.phase === "ENDED") notes.push("Ended");
  if (meal.hasOverride && meal.served) notes.push("Changed for this day");

  let head: { label: string; tone: Tone };
  if (meal.current?.state === "WITHDRAWN") {
    head = { label: "Withdrawn", tone: "withdrawn" };
    if (!meal.served) notes.push("Not served");
  } else if (meal.current) {
    head = meal.pendingChanges ? { label: "Changes to publish", tone: "changed" } : { label: `Published · v${meal.current.version}`, tone: "published" };
    if (meal.pendingChanges) notes.unshift(`v${meal.current.version} live`);
    if (!meal.served) notes.push("Not served");
  } else if (!meal.served) {
    head = { label: meal.hasOverride ? "Not served" : "Nothing planned", tone: "off" };
  } else {
    head = { label: "Not published", tone: "none" };
  }
  return { ...head, note: notes.join(" · ") };
}

function Planner({
  messId,
  data,
  range,
  span,
  go,
}: {
  messId: string;
  data: MenuCalendarResponse;
  range: { from: string; to: string };
  span: number;
  go: (next: { from?: string | null; days?: number }) => void;
}) {
  const unit = span === 7 ? "week" : "4 weeks";
  return (
    <section aria-labelledby="menus-plan-heading" className="space-y-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 id="menus-plan-heading" className={`${H2} mr-auto`}>
          Plan ahead
        </h2>
        <div className="flex items-center gap-1 rounded-full border border-[#e7ddd0] bg-white p-1">
          <button
            type="button"
            aria-label={`Previous ${unit}`}
            onClick={() => go({ from: shiftDate(range.from, -span) })}
            className="grid size-9.5 place-items-center rounded-full text-lg transition-colors hover:bg-[#f3ece2]"
          >
            <span aria-hidden="true">‹</span>
          </button>
          <span className="px-2.5 text-sm font-semibold tabular-nums">{rangeLabel(range.from, range.to)}</span>
          <button
            type="button"
            aria-label={`Next ${unit}`}
            onClick={() => go({ from: shiftDate(range.from, span) })}
            className="grid size-9.5 place-items-center rounded-full text-lg transition-colors hover:bg-[#f3ece2]"
          >
            <span aria-hidden="true">›</span>
          </button>
        </div>
        <Button onClick={() => go({ from: null })}>Today</Button>
        <div role="group" aria-label="Show" className="flex gap-0.5 rounded-full bg-[#f3ece2] p-1">
          {SPANS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={span === s}
              onClick={() => go({ days: s })}
              className={`min-h-9.5 rounded-full px-3.5 text-[0.8125rem] transition-colors duration-150 ${
                span === s ? "bg-white font-bold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "font-medium text-[#6b6158] hover:text-charcoal"
              }`}
            >
              {s === 7 ? "1 week" : "4 weeks"}
            </button>
          ))}
        </div>
      </div>

      {data.template ? null : (
        <Alert tone="info" title="No default template">
          Days show only the changes made for them.{" "}
          <Link to={templatesPath(messId)} className={linkClass}>
            Choose a default template
          </Link>
        </Alert>
      )}

      <div className={`${CARD} overflow-x-auto`}>
        <table className="w-full min-w-[40rem] border-separate border-spacing-0 text-left text-sm">
          <caption className="sr-only">Menus by date and meal type</caption>
          <thead className="bg-cream text-xs font-semibold tracking-[0.06em] text-[#6b6158] uppercase">
            <tr>
              <th scope="col" className="w-40 py-3.5 pr-3 pl-5.5 font-semibold">
                Date
              </th>
              {data.mealTypes.map((t) => (
                <th key={t.id} scope="col" className="px-1.5 py-3.5 font-semibold last:pr-5.5">
                  {t.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.days.map((day) => {
              const isToday = day.date === data.businessDate;
              const past = day.date < data.businessDate;
              const names = new Map(data.mealTypes.map((t) => [t.id, t.name]));
              return (
                <tr key={day.date} className={isToday ? "bg-[#fff8f5] shadow-[inset_4px_0_0_var(--color-brand-600)]" : ""}>
                  <th scope="row" className="border-t border-[#f3ece2] py-3 pr-3 pl-5.5 align-middle font-normal">
                    <Link to={menuDayPath(messId, day.date)} className="group flex items-center gap-3 text-charcoal">
                      <span
                        aria-hidden="true"
                        className={`grid size-11 shrink-0 place-items-center rounded-2xl font-display text-xl font-semibold transition-colors ${
                          isToday ? "bg-brand-600 text-white" : past ? "bg-[#f3ece2] text-[#8a8178]" : "bg-cream text-charcoal group-hover:bg-brand-50"
                        }`}
                      >
                        {Number(day.date.slice(8))}
                      </span>
                      <span className="flex flex-col">
                        <span className="sr-only">{formatMenuDate(day.date, "short")}</span>
                        <b aria-hidden="true" className="text-sm font-semibold group-hover:text-brand-700">
                          {formatMenuDate(day.date, "short").split(",")[0]}
                        </b>
                        <span className={`text-xs ${isToday ? "font-bold text-brand-700" : "text-[#6b6158]"}`}>{isToday ? "Today" : past ? "Past" : ""}</span>
                      </span>
                    </Link>
                  </th>
                  {day.meals.map((meal) => {
                    const cell = mealCell(meal, day.date, data.timeZone);
                    const tone = TONES[cell.tone];
                    return (
                      <td key={meal.mealTypeId} className="border-t border-[#f3ece2] px-1.5 py-3 align-middle last:pr-5.5">
                        <Link
                          to={menuDayPath(messId, day.date)}
                          aria-label={`${names.get(meal.mealTypeId) ?? "Meal"}, ${formatMenuDate(day.date, "short")}: ${cell.label}${cell.note ? `, ${cell.note}` : ""}`}
                          className={`flex min-h-13 flex-col justify-center gap-0.5 rounded-2xl border px-3.5 py-2 transition-[border-color,box-shadow] duration-200 hover:border-[#d9c9b4] hover:shadow-[0_10px_22px_-18px_rgba(60,30,15,0.5)] ${tone.cell}`}
                        >
                          <span className={`flex items-center gap-1.5 text-[0.8125rem] font-bold ${tone.ink}`}>
                            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${tone.dot}`} />
                            {cell.label}
                          </span>
                          {cell.note ? <span className="text-xs text-[#6b6158]">{cell.note}</span> : null}
                        </Link>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul aria-label="Colour key" className="flex flex-wrap gap-x-4.5 gap-y-2 text-xs text-[#5b524a]">
        {(
          [
            ["published", "Published"],
            ["changed", "Changes to publish"],
            ["none", "Not published"],
            ["withdrawn", "Withdrawn"],
            ["off", "Not served"],
          ] as const
        ).map(([tone, label]) => (
          <li key={tone} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2 rounded-full ${TONES[tone].dot}`} />
            {label}
          </li>
        ))}
        <li className="ml-auto">Open any day or meal to edit it.</li>
      </ul>
    </section>
  );
}
