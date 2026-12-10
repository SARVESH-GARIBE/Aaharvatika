import type { PublishedDayView, PublishedMealView } from "@aaharvatika/shared";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { ImageSurface } from "../../components/ui/ImageSurface";
import { glassDark, glassWhite } from "../../components/ui/styles";
import { mealImage } from "../../lib/images";
import { formatMenuDate, formatTimeIn } from "../menu-days/day-state";
import { closureText } from "../publishing/PreviewView";
import { mealClosed, serviceStatus, type ServiceTone } from "./menu-status";

const TONE: Record<ServiceTone, BadgeTone> = { changeable: "warning", final: "info", serving: "success", ended: "neutral" };

/**
 * One date of PUBLISHED menus, read-only. Shows only what the server's allow-listed read returns: no drafts,
 * templates, history or authors. Shared by every screen that shows published menus (kitchen, students, messwala).
 * `serviceTimes` adds the serving hours to each card even while the menu may still change.
 */
export function PublishedMenuDay({ day, businessDate, timeZone, serviceTimes = false }: { day: PublishedDayView; businessDate: string; timeZone: string; serviceTimes?: boolean }) {
  const headingId = `published-${day.date}`;
  const label = day.date === businessDate ? "Today" : null;
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="text-lg font-semibold">
          {formatMenuDate(day.date)}
        </h2>
        {label ? <Badge tone="dark">{label}</Badge> : null}
      </div>
      {day.closure ? <p className="rounded-md border border-warning-200 bg-warning-50 px-4 py-2.5 text-sm text-warning-900">{closureText(day.closure)}</p> : null}
      {day.meals.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong bg-white/70 px-4 py-5 text-sm text-slate-600">Nothing has been published for this day yet.</p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {day.meals.map((meal) => (
            <MealCard key={meal.mealTypeId} meal={meal} date={day.date} timeZone={timeZone} closed={mealClosed(day, meal.mealTypeId)} serviceTimes={serviceTimes} />
          ))}
        </ul>
      )}
    </section>
  );
}

function MealCard({ meal, date, timeZone, closed, serviceTimes }: { meal: PublishedMealView; date: string; timeZone: string; closed: boolean; serviceTimes: boolean }) {
  // A meal the mess closed after publishing is not prepared or collected: say so instead of its service status.
  const status = closed ? { text: "Closed — no service", tone: "ended" as const } : serviceStatus(meal, date, timeZone);
  return (
    <ImageSurface
      as="li"
      aria-label={`${meal.name}, ${formatMenuDate(date, "short")}`}
      src={mealImage(meal.key)}
      hoverZoom
      imgFilter={status.tone === "ended" ? "grayscale-[50%]" : ""}
      className="flex min-h-[22rem] flex-col gap-3 p-3"
    >
      <div className={`${glassDark} flex flex-wrap items-center justify-between gap-2 px-4 py-3`}>
        <h3 className="text-lg font-semibold text-white">{meal.name}</h3>
        <Badge tone={closed ? "warning" : TONE[status.tone]}>{status.text}</Badge>
      </div>
      {/* Compact white glass, the same as the day editor's meal cards. */}
      <div className={`${glassWhite} mt-auto space-y-1 px-3.5 py-3`}>
        <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm leading-snug">
          {meal.items.map((item) => (
            <li key={item.id} className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-brand-500" />
              <span>
                <span className="font-semibold text-charcoal">{item.name}</span>
                {item.description ? <span className="text-slate-700">{` — ${item.description}`}</span> : null}
                {item.note ? <span className="text-slate-600"> ({item.note})</span> : null}
              </span>
            </li>
          ))}
        </ul>
        {meal.note ? <p className="text-sm text-slate-700">Note: {meal.note}</p> : null}
        {serviceTimes ? (
          <p className="text-xs font-medium text-slate-600">
            Serves {formatTimeIn(meal.service.startsAt, timeZone)}–{formatTimeIn(meal.service.endsAt, timeZone)}
          </p>
        ) : null}
      </div>
    </ImageSurface>
  );
}
