import { COOKING_STATUSES, cookingTransitionAllowed, type AttentionItem, type CookingStatus, type TodayMealView, type TodayResponse } from "@aaharvatika/shared";
import { Link } from "react-router";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { useToast } from "../../components/ui/Toast";
import { describeError } from "../../lib/errors";
import { useSetCooking } from "./today.queries";
import { cardClass, linkClass } from "../../components/ui/styles";
import { formatTimeIn } from "../menu-days/day-state";

const PHASE: Record<NonNullable<TodayMealView["service"]>["phase"], { text: string; tone: BadgeTone }> = {
  OPEN: { text: "Menu may change", tone: "warning" },
  LOCKED: { text: "Menu final", tone: "info" },
  IN_SERVICE: { text: "Serving now", tone: "success" },
  ENDED: { text: "Service ended", tone: "neutral" },
};

export const COOKING: Record<CookingStatus, { text: string; tone: BadgeTone }> = {
  NOT_STARTED: { text: "Not started", tone: "neutral" },
  COOKING: { text: "Cooking", tone: "warning" },
  READY: { text: "Ready", tone: "success" },
};

/** The kitchen's cooking status (S1): shown to everyone; kitchen staff also get the buttons to change it. */
function CookingRow({ meal, date, timeZone, editable }: { meal: TodayMealView; date: string; timeZone: string; editable: boolean }) {
  const c = meal.cooking;
  const when = c.updatedAt ? `updated ${formatTimeIn(c.updatedAt, timeZone)}${c.updatedByName ? ` by ${c.updatedByName}` : ""}` : "";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label={`${meal.name} cooking`}>
      <span className="font-medium text-charcoal">Cooking:</span>
      <Badge tone={COOKING[c.status].tone}>{COOKING[c.status].text}</Badge>
      {when ? <span className="text-xs text-slate-600">{when}</span> : null}
      {editable ? <CookingButtons meal={meal} date={date} /> : null}
    </div>
  );
}

function CookingButtons({ meal, date }: { meal: TodayMealView; date: string }) {
  const set = useSetCooking();
  const toast = useToast();
  // Closed meals and meals without a service time today cannot be cooked; the server refuses them too.
  const unavailable = meal.closed || meal.service === null;
  if (unavailable) return <span className="text-xs text-slate-600">{meal.closed ? "Closed today" : "Not served today"}</span>;
  return (
    <div role="group" aria-label={`Set ${meal.name} cooking status`} className="ml-auto flex gap-1">
      {COOKING_STATUSES.map((s) => (
        <button
          key={s}
          type="button"
          aria-pressed={meal.cooking.status === s}
          disabled={set.isPending || meal.cooking.status === s || !cookingTransitionAllowed(meal.cooking.status, s)}
          onClick={() =>
            set.mutate(
              { date, mealTypeId: meal.mealTypeId, status: s },
              { onError: (e) => toast.show("error", describeError(e).message) },
            )
          }
          className={`min-h-9 rounded-full px-3.5 text-sm font-medium ring-1 ring-inset transition-colors duration-150 disabled:cursor-not-allowed ${
            meal.cooking.status === s ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-charcoal ring-line hover:bg-canvas disabled:opacity-50"
          }`}
        >
          {COOKING[s].text}
        </button>
      ))}
    </div>
  );
}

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
export function TodayMealCard({ meal, timeZone, date, kitchen = false }: { meal: TodayMealView; timeZone: string; date: string; kitchen?: boolean }) {
  const c = meal.counts;
  const progress = c.expectedStudents > 0 ? Math.min(100, Math.round((Math.min(c.collected, c.expectedStudents) / c.expectedStudents) * 100)) : 0;
  return (
    <li aria-label={meal.name} className={`${cardClass} flex flex-col gap-3 p-4 ${meal.closed ? "opacity-90" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">{meal.name}</h3>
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

      <CookingRow meal={meal} date={date} timeZone={timeZone} editable={kitchen} />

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

/** `kitchen`: the kitchen's own screen, where cooking status can be set (only for the mess's today). */
export function TodayMealsGrid({ data, kitchen = false }: { data: TodayResponse; kitchen?: boolean }) {
  return (
    <ul aria-label="Today's meals" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {data.meals.map((m) => (
        <TodayMealCard key={m.mealTypeId} meal={m} timeZone={data.timeZone} date={data.date} kitchen={kitchen && data.date === data.businessDate} />
      ))}
    </ul>
  );
}

const SEVERITY: Record<AttentionItem["severity"], string> = {
  danger: "bg-red-500",
  warning: "bg-warning-500",
  info: "bg-slate-400",
};

/** Messwala only: live conditions from the database, one compact row each, linking to where it is resolved. */
export function AttentionList({ items, base }: { items: AttentionItem[]; base: string }) {
  if (items.length === 0) return null;
  return (
    <ul aria-label="Needs attention" className="divide-y divide-line">
      {items.map((a, n) => (
        <li key={`${a.code}-${n}`} className="flex items-center gap-2 py-1.5 text-sm">
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${SEVERITY[a.severity]}`} />
          <span className="font-semibold">{a.title}</span>
          <span className="min-w-0 flex-1 truncate text-slate-600" title={a.detail}>
            {a.detail}
          </span>
          {a.path ? (
            <Link className={linkClass} to={`${base}/${a.path}`}>
              Open
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The messwala's compact meal card: name, collected count and menu status only. */
export function TodayMealSummary({ meal }: { meal: TodayMealView }) {
  const c = meal.counts;
  const status = meal.closed ? { text: "Closed", tone: "danger" as const } : meal.menu ? { text: "Published", tone: "success" as const } : { text: "Not published", tone: "neutral" as const };
  return (
    <li aria-label={meal.name} className={`${cardClass} flex items-center gap-3 px-4 py-3`}>
      <div className="min-w-0">
        <h3 className="truncate text-sm font-semibold">{meal.name}</h3>
        <p className="text-xs text-slate-600">
          <span className="text-lg font-semibold tabular-nums text-charcoal">{c.collected}</span>
          {c.expectedTotal > 0 ? ` / ${c.expectedTotal}` : ""} collected
        </p>
      </div>
      <Badge tone={status.tone} className="ml-auto">
        {status.text}
      </Badge>
    </li>
  );
}
