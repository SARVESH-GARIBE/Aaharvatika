import type { AttentionItem, TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { Link } from "react-router";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { cardClass, linkClass } from "../../components/ui/styles";
import { formatTimeIn } from "../menu-days/day-state";

const PHASE: Record<NonNullable<TodayMealView["service"]>["phase"], { text: string; tone: BadgeTone }> = {
  OPEN: { text: "Menu may change", tone: "warning" },
  LOCKED: { text: "Menu final", tone: "info" },
  IN_SERVICE: { text: "Serving now", tone: "success" },
  ENDED: { text: "Service ended", tone: "neutral" },
};

/** One figure: a big number with its label. */
function Figure({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-3xl font-semibold text-charcoal" : "text-lg font-semibold text-charcoal"}`}>{value}</dd>
    </div>
  );
}

/** One meal of the day: status, expected vs collected, preparation changes and the published menu. */
export function TodayMealCard({ meal, timeZone }: { meal: TodayMealView; timeZone: string }) {
  const c = meal.counts;
  const progress = c.expectedStudents > 0 ? Math.min(100, Math.round((Math.min(c.collected, c.expectedStudents) / c.expectedStudents) * 100)) : 0;
  return (
    <li aria-label={meal.name} className={`${cardClass} flex flex-col gap-3 p-4 ${meal.closed ? "opacity-90" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold">{meal.name}</h3>
        {meal.service ? <span className="text-sm text-slate-600">{`${formatTimeIn(meal.service.startsAt, timeZone)}–${formatTimeIn(meal.service.endsAt, timeZone)}`}</span> : null}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {meal.closed ? (
            <Badge tone="danger">Closed</Badge>
          ) : (
            <>
              {meal.service ? <Badge tone={PHASE[meal.service.phase].tone}>{PHASE[meal.service.phase].text}</Badge> : <Badge tone="neutral">No service time</Badge>}
              <Badge tone={c.basis === "CUTOFF_PASSED" ? "dark" : "warning"}>{c.basis === "CUTOFF_PASSED" ? "Cutoff passed" : "Provisional"}</Badge>
            </>
          )}
        </span>
      </div>

      {meal.closed ? (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          Closed — nothing to prepare or collect{meal.closure?.reason ? ` (${meal.closure.reason})` : ""}.{c.collected > 0 ? ` ${c.collected} collected before the closure.` : ""}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-3">
            <Figure label="To prepare" value={c.expectedTotal} strong />
            <Figure label="Collected" value={c.collected} strong />
            <Figure label="Still to come" value={c.remaining} strong />
          </dl>
          <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-brand-500" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-slate-600">
            {`${c.scheduled} on plan − ${c.skipped} skipped + ${c.extraMeals} extra meal${c.extraMeals === 1 ? "" : "s"}`}
            {c.guests > 0 ? ` + ${c.guests} guest${c.guests === 1 ? "" : "s"}` : ""}
            {c.basis === "PROVISIONAL" && c.cutoffAt ? ` · cutoff at ${formatTimeIn(c.cutoffAt, timeZone)}` : ""}
          </p>
          {meal.items.length > 0 ? (
            <ul aria-label={`${meal.name} portion changes`} className="flex flex-wrap gap-2 text-sm">
              {meal.items.map((i) => (
                <li key={i.itemId} className="rounded-md bg-brand-50 px-2 py-1 text-brand-900">
                  {i.name}: {i.extra > 0 ? `+${i.extra}` : ""}
                  {i.extra > 0 && i.fewer > 0 ? " / " : ""}
                  {i.fewer > 0 ? `−${i.fewer}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}

      <div className="border-t border-line pt-2 text-sm">
        {meal.menu ? (
          <p>
            <span className="font-medium text-charcoal">Menu: </span>
            {meal.menu.items.map((i) => i.name).join(", ") || "—"}
            {meal.menu.note ? <span className="text-slate-600"> · {meal.menu.note}</span> : null}
          </p>
        ) : (
          <p className="text-slate-600">No menu published.</p>
        )}
      </div>
    </li>
  );
}

export function TodayMealsGrid({ data }: { data: TodayResponse }) {
  return (
    <ul aria-label="Today's meals" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {data.meals.map((m) => (
        <TodayMealCard key={m.mealTypeId} meal={m} timeZone={data.timeZone} />
      ))}
    </ul>
  );
}

const SEVERITY: Record<AttentionItem["severity"], string> = {
  danger: "border-red-200 bg-red-50 text-red-900",
  warning: "border-warning-200 bg-warning-50 text-warning-900",
  info: "border-line bg-white text-charcoal",
};

/** Messwala only: live conditions from the database, each linking to the screen where it is resolved. */
export function AttentionList({ items, base }: { items: AttentionItem[]; base: string }) {
  if (items.length === 0) return <p className="text-sm text-slate-600">Nothing needs attention right now.</p>;
  return (
    <ul aria-label="Needs attention" className="space-y-2">
      {items.map((a, n) => (
        <li key={`${a.code}-${n}`} className={`rounded-md border px-3 py-2 text-sm ${SEVERITY[a.severity]}`}>
          <p className="font-semibold">{a.title}</p>
          <p>
            {a.detail}{" "}
            {a.path ? (
              <Link className={linkClass} to={`${base}/${a.path}`}>
                Open
              </Link>
            ) : null}
          </p>
        </li>
      ))}
    </ul>
  );
}
