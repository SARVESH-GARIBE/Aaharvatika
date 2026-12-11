import type { ClosureView, PreviewDayView, PreviewMealView, PreviewResponse } from "@aaharvatika/shared";
import { formatMenuDate } from "../menu-days/day-state";
import { CHANGE_TEXT, STATUS_BADGES, statusExplanation, totalsText, WARNING_TEXT, type StatusTone } from "./publish-state";

const badge = "rounded-full px-2 py-0.5 text-xs font-medium";
const TONES: Record<StatusTone, string> = {
  publish: "bg-success-50 text-success-800 ring-1 ring-inset ring-success-100",
  same: "bg-slate-100 text-slate-700",
  skip: "bg-warning-100 text-warning-900",
  final: "bg-charcoal text-white",
};

const CLOSURE_KIND: Record<ClosureView["kind"], string> = { HOLIDAY: "Holiday", WEEKLY_OFF: "Weekly off", EMERGENCY: "Emergency closure" };

export function closureText(closure: ClosureView): string {
  const what = closure.wholeDay ? "The mess is closed all day" : "The mess is closed for some meals";
  return `${CLOSURE_KIND[closure.kind]}: ${what}${closure.reason ? ` (${closure.reason})` : ""}.`;
}

/**
 * Exactly what the server says publishing this range would do: every date and every meal, with the
 * content that would be published, and every skipped meal listed and explained (never hidden).
 */
export function PreviewView({ preview }: { preview: PreviewResponse }) {
  return (
    <section aria-labelledby="preview-heading" className="space-y-4">
      <div>
        <h2 id="preview-heading" className="text-base font-semibold">
          Preview
        </h2>
        <p className="text-sm text-slate-600">
          {preview.template ? (
            <>
              From template <span className="font-medium">{preview.template.name}</span> (version {preview.template.revision}) and the changes made for single days.
            </>
          ) : (
            "From the changes made for single days only (no template)."
          )}{" "}
          {preview.closedDays === "include" ? "Closed days are included." : "Closed days are skipped."}
        </p>
        <p role="note" className="mt-1 text-sm text-slate-700" aria-label="Preview totals">
          {totalsText(preview.totals).join(" · ") || "No meals in this range."}
        </p>
      </div>
      {preview.days.map((day) => (
        <PreviewDay key={day.date} day={day} preview={preview} />
      ))}
    </section>
  );
}

function PreviewDay({ day, preview }: { day: PreviewDayView; preview: PreviewResponse }) {
  const headingId = `preview-day-${day.date}`;
  return (
    <section aria-labelledby={headingId} className="rounded-xl border border-line bg-white shadow-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <h3 id={headingId} className="font-semibold">
          {formatMenuDate(day.date)}
        </h3>
        {day.date === preview.businessDate ? <span className={`${badge} bg-charcoal text-white`}>Today</span> : null}
      </div>
      {day.closure ? <p className="border-b border-warning-200 bg-warning-50 px-4 py-2 text-sm text-warning-900">{closureText(day.closure)}</p> : null}
      {day.meals.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-600">This mess has no active meal types.</p>
      ) : (
        <ul className="divide-y divide-line">
          {day.meals.map((meal) => (
            <PreviewMeal key={meal.mealTypeId} meal={meal} date={day.date} timeZone={preview.timeZone} />
          ))}
        </ul>
      )}
      {day.ignored.length > 0 ? <p className="border-t border-line px-4 py-2 text-xs text-slate-600">{WARNING_TEXT.ARCHIVED_MEAL_TYPE_IGNORED}</p> : null}
    </section>
  );
}

function PreviewMeal({ meal, date, timeZone }: { meal: PreviewMealView; date: string; timeZone: string }) {
  const status = STATUS_BADGES[meal.status];
  const label = `${meal.name}, ${formatMenuDate(date, "short")}`;
  return (
    <li aria-label={label} className="space-y-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{meal.name}</span>
        <span className={`${badge} ${TONES[status.tone]}`}>{status.text}</span>
        {meal.nextVersion ? <span className={`${badge} bg-slate-100 text-slate-700`}>Version {meal.nextVersion}</span> : null}
        {meal.source ? <span className="text-xs text-slate-600">{meal.source === "OVERRIDE" ? "Changed for this day" : "From template"}</span> : null}
      </div>
      <p className="text-slate-600">{statusExplanation(meal, date, timeZone)}</p>
      {meal.items.length > 0 ? (
        <div>
          <ul className="list-disc space-y-0.5 pl-5">
            {meal.items.map((item, index) => (
              <li key={index}>
                <span className="font-medium">{item.name}</span>
                {item.description ? ` — ${item.description}` : ""}
                {item.note ? <span className="text-slate-600"> ({item.note})</span> : null}
              </li>
            ))}
          </ul>
          {meal.note ? <p className="mt-1 text-slate-600">Note: {meal.note}</p> : null}
        </div>
      ) : null}
      {meal.changes.length > 0 && meal.currentVersion !== null && meal.status === "CHANGED" ? (
        <p className="text-xs text-slate-600">{meal.changes.map((c) => CHANGE_TEXT[c]).join(" · ")}</p>
      ) : null}
      {meal.warnings.length > 0 ? (
        <ul className="space-y-0.5">
          {meal.warnings.map((w) => (
            <li key={w} className="text-xs font-medium text-warning-800">
              ⚠ {WARNING_TEXT[w]}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
