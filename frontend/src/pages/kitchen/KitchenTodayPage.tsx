import { COOKING_STATUSES, cookingTransitionAllowed, type TodayMealView, type TodayResponse } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { Pill, type PillTone } from "../../features/billing/look";
import { formatMenuDate, formatTimeIn } from "../../features/menu-days/day-state";
import { KitchenShortages } from "../../features/shortages/KitchenShortages";
import { COOKING } from "../../features/today/TodayMeals";
import { useKitchenToday, useSetCooking } from "../../features/today/today.queries";
import { describeError } from "../../lib/errors";

type Phase = NonNullable<TodayMealView["service"]>["phase"];

const PHASE: Record<Phase, { text: string; tone: PillTone; dot: string }> = {
  OPEN: { text: "Menu may change", tone: "amber", dot: "bg-[#d39a3a]" },
  LOCKED: { text: "Menu final", tone: "blue", dot: "bg-[#5b6ba3]" },
  IN_SERVICE: { text: "Serving now", tone: "leaf", dot: "bg-leaf" },
  ENDED: { text: "Service ended", tone: "stone", dot: "bg-[#b9ad9f]" },
};

function phaseOf(meal: TodayMealView): { text: string; tone: PillTone; dot: string } {
  if (meal.closed) return { text: "Closed", tone: "due", dot: "bg-brand-600" };
  if (!meal.service) return { text: "No service time", tone: "stone", dot: "bg-[#b9ad9f]" };
  return PHASE[meal.service.phase];
}

const serviceTime = (meal: TodayMealView, timeZone: string) => (meal.service ? `${formatTimeIn(meal.service.startsAt, timeZone)}–${formatTimeIn(meal.service.endsAt, timeZone)}` : "No service time");

/** The meal the kitchen most likely cares about now: the one being served, else the next one, else the first. */
function defaultMeal(meals: TodayMealView[]): string | undefined {
  const live = meals.filter((m) => !m.closed);
  return (
    live.find((m) => m.service?.phase === "IN_SERVICE") ??
    live.find((m) => m.service && m.service.phase !== "ENDED") ??
    live[0] ??
    meals[0]
  )?.mealTypeId;
}

/**
 * The kitchen's Today: one meal at a time in large type (plates to prepare, collection, cooking step, menu and
 * portion changes), the day's other meals beside it, and shortages. Counts, menus and closures only: no names,
 * phone numbers or billing.
 */
export function KitchenTodayPage() {
  const today = useKitchenToday();
  const [picked, setPicked] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <p className="text-[0.8125rem] font-semibold text-brand-700">{today.data ? `${formatMenuDate(today.data.date)} · updates every minute` : ""}</p>
          <h1 className="mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-charcoal">Today in the kitchen</h1>
        </div>
        {today.data && today.data.meals.length > 0 ? <MealPicker meals={today.data.meals} value={picked ?? defaultMeal(today.data.meals)} onChange={setPicked} /> : null}
      </header>
      {today.isPending ? (
        <ListSkeleton label="Loading today…" rows={3} />
      ) : today.isError ? (
        <>
          <Alert tone="error">{describeError(today.error).message}</Alert>
          <Button onClick={() => void today.refetch()}>Try again</Button>
        </>
      ) : (
        <TodayBody data={today.data} picked={picked ?? defaultMeal(today.data.meals)} onPick={setPicked} />
      )}
    </div>
  );
}

function MealPicker({ meals, value, onChange }: { meals: TodayMealView[]; value: string | undefined; onChange: (id: string) => void }) {
  return (
    <div role="group" aria-label="Meals today" className="inline-flex flex-wrap rounded-full bg-[#f3ece2] p-1">
      {meals.map((m) => {
        const on = m.mealTypeId === value;
        return (
          <button
            key={m.mealTypeId}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(m.mealTypeId)}
            className={`inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-sm transition-colors ${on ? "bg-white font-semibold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "font-medium text-[#5b524a] hover:text-charcoal"}`}
          >
            <span aria-hidden="true" className={`size-2 rounded-full ${phaseOf(m).dot}`} />
            {m.name}
          </button>
        );
      })}
    </div>
  );
}

function TodayBody({ data, picked, onPick }: { data: TodayResponse; picked: string | undefined; onPick: (id: string) => void }) {
  const meal = data.meals.find((m) => m.mealTypeId === picked) ?? data.meals[0];
  const others = data.meals.filter((m) => m !== meal);
  // Cooking can only be set for the mess's own today; the server refuses any other day too.
  const editable = data.date === data.businessDate;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-5">
        {meal ? (
          <MealCard meal={meal} date={data.date} timeZone={data.timeZone} editable={editable} />
        ) : (
          <p className="rounded-3xl border border-dashed border-[#e4d8c8] bg-white px-5 py-8 text-center text-sm text-[#5b524a]">No meals are served today.</p>
        )}
        {others.length > 0 ? (
          <div className="grid gap-3.5 sm:grid-cols-2">
            {others.map((m) => (
              <OtherMeal key={m.mealTypeId} meal={m} timeZone={data.timeZone} onPick={() => onPick(m.mealTypeId)} />
            ))}
          </div>
        ) : null}
      </div>
      <aside className="min-w-0 space-y-5">
        <KitchenShortages meals={data.meals} />
        <TheDay meals={data.meals} timeZone={data.timeZone} />
      </aside>
    </div>
  );
}

function MealCard({ meal, date, timeZone, editable }: { meal: TodayMealView; date: string; timeZone: string; editable: boolean }) {
  const c = meal.counts;
  const phase = phaseOf(meal);
  const progress = c.expectedTotal > 0 ? Math.min(100, Math.round((c.collected / c.expectedTotal) * 100)) : 0;
  return (
    <section aria-label={meal.name} className="overflow-hidden rounded-[1.75rem] border border-[#efe6da] bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-[#f3ece2] bg-cream px-6 py-4">
        <h2 className="font-display text-[1.75rem] font-semibold text-charcoal">{meal.name}</h2>
        <Pill tone={phase.tone}>{phase.text}</Pill>
        <span className="ml-auto text-sm tabular-nums text-[#5b524a]">{serviceTime(meal, timeZone)}</span>
      </div>

      {meal.closed ? (
        <div className="space-y-3 px-6 py-5">
          <p className="rounded-2xl bg-brand-50 px-4 py-3 text-[0.9375rem] text-brand-800">
            Closed — nothing to prepare or collect{meal.closure?.reason ? ` (${meal.closure.reason})` : ""}.{c.collected > 0 ? ` ${c.collected} collected before the closure.` : ""}
          </p>
          <Cooking meal={meal} date={date} timeZone={timeZone} editable={editable} />
        </div>
      ) : (
        <div className="flex flex-wrap gap-6 px-6 py-5">
          <div className="flex min-w-[15rem] flex-1 flex-col gap-3.5">
            <div>
              <p className="text-[0.8125rem] font-semibold text-[#5b524a]">Plates to prepare</p>
              <p className="mt-1 font-display text-[3.25rem] leading-none font-semibold tabular-nums text-charcoal">{c.expectedTotal}</p>
              <p className="mt-1.5 text-sm text-[#5b524a]">
                {`${c.expectedStudents} student${c.expectedStudents === 1 ? "" : "s"}`}
                {c.guests > 0 ? ` + ${c.guests} guest${c.guests === 1 ? "" : "s"}` : ""}
              </p>
              <p className="mt-1 text-xs text-[#6b6158]">
                {c.basis === "CUTOFF_PASSED" ? "Final count. The cutoff has passed." : c.cutoffAt ? `Can still change until ${formatTimeIn(c.cutoffAt, timeZone)}` : "Can still change"}
              </p>
            </div>
            <div>
              <div className="flex justify-between text-[0.8125rem] text-[#5b524a]">
                <span>
                  <strong className="text-charcoal">{c.collected}</strong> collected
                </span>
                <span>{c.remaining} still to come</span>
              </div>
              <div aria-hidden="true" className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-[#f3ece2]">
                <div className="h-full rounded-full bg-leaf" style={{ width: `${progress}%` }} />
              </div>
            </div>
          </div>
          <Cooking meal={meal} date={date} timeZone={timeZone} editable={editable} />
        </div>
      )}

      <div className="flex flex-wrap gap-5 px-6 pb-6">
        <div className="min-w-[15rem] flex-1 rounded-[1.25rem] bg-cream px-4 py-3.5">
          <p className="mb-2 text-[0.8125rem] font-semibold text-[#5b524a]">On the menu</p>
          {meal.menu ? (
            <>
              <ul aria-label={`${meal.name} menu`} className="flex flex-wrap gap-1.5">
                {meal.menu.items.map((i) => (
                  <li key={i.id} className="rounded-full border border-[#efe6da] bg-white px-3 py-1.5 text-sm text-charcoal">
                    {i.name}
                  </li>
                ))}
              </ul>
              {meal.menu.note ? <p className="mt-2.5 text-[0.8125rem] text-[#5b524a]">Note: {meal.menu.note}</p> : null}
            </>
          ) : (
            <p className="text-sm text-[#6b6158]">No menu published.</p>
          )}
        </div>
        {meal.closed ? null : (
          <div className="min-w-[14rem] flex-1 rounded-[1.25rem] border border-[#efe6da] px-4 py-3.5">
            <p className="mb-2 text-[0.8125rem] font-semibold text-[#5b524a]">Portion changes</p>
            {meal.items.length === 0 ? (
              <p className="text-sm text-[#6b6158]">None. Make the usual portions.</p>
            ) : (
              <ul aria-label={`${meal.name} portion changes`}>
                {meal.items.map((i) => (
                  <li key={i.itemId} className="flex items-center justify-between gap-3 border-b border-[#f3ece2] py-1.5 text-sm last:border-0">
                    <span>{i.name}</span>
                    <span className="flex gap-2 font-semibold tabular-nums">
                      {i.extra > 0 ? <span className="text-leaf-dark">{`+${i.extra} extra`}</span> : null}
                      {i.fewer > 0 ? <span className="text-brand-700">{`−${i.fewer} fewer`}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

const STEP_MARK = { NOT_STARTED: "1", COOKING: "2", READY: "✓" } as const;

/** The three cooking steps as big buttons; a step cannot be skipped (the server enforces it too). */
function Cooking({ meal, date, timeZone, editable }: { meal: TodayMealView; date: string; timeZone: string; editable: boolean }) {
  const set = useSetCooking();
  const toast = useToast();
  const c = meal.cooking;
  const note = c.updatedAt ? `Set${c.updatedByName ? ` by ${c.updatedByName}` : ""} at ${formatTimeIn(c.updatedAt, timeZone)}` : "Not set yet today";
  return (
    <div aria-label={`${meal.name} cooking`} className="flex min-w-[16rem] flex-1 flex-col gap-2.5">
      <p className="text-[0.8125rem] font-semibold text-[#5b524a]">
        Cooking<span className="sr-only">: {COOKING[c.status].text}</span>
      </p>
      {meal.closed ? (
        <p className="text-sm text-[#6b6158]">Closed today</p>
      ) : !editable ? (
        <p className="text-sm text-charcoal">{COOKING[c.status].text}</p>
      ) : meal.service === null ? (
        <p className="text-sm text-[#6b6158]">Not served today</p>
      ) : (
        <div role="group" aria-label={`Set ${meal.name} cooking status`} className="grid grid-cols-3 gap-2">
          {COOKING_STATUSES.map((s) => {
            const on = c.status === s;
            return (
              <button
                key={s}
                type="button"
                aria-pressed={on}
                disabled={set.isPending || on || !cookingTransitionAllowed(c.status, s)}
                onClick={() => set.mutate({ date, mealTypeId: meal.mealTypeId, status: s }, { onError: (e) => toast.show("error", describeError(e).message) })}
                className={`flex min-h-[5.5rem] flex-col items-center justify-center gap-1.5 rounded-[1.25rem] text-sm font-semibold transition-colors disabled:cursor-not-allowed ${
                  on ? "bg-leaf text-white" : "border border-[#efe6da] bg-white text-charcoal hover:bg-cream disabled:opacity-50"
                }`}
              >
                <span aria-hidden="true" className={`grid size-7 place-items-center rounded-full text-xs ${on ? "bg-white/20" : "border border-[#e4d8c8] text-[#6b6158]"}`}>
                  {STEP_MARK[s]}
                </span>
                {COOKING[s].text}
              </button>
            );
          })}
        </div>
      )}
      <p className="text-xs text-[#6b6158]">{note}</p>
    </div>
  );
}

function OtherMeal({ meal, timeZone, onPick }: { meal: TodayMealView; timeZone: string; onPick: () => void }) {
  const phase = phaseOf(meal);
  const c = meal.counts;
  const line = meal.closed ? `Closed${meal.closure?.reason ? ` · ${meal.closure.reason}` : ""}` : meal.service?.phase === "ENDED" ? `${c.collected} collected` : `${c.expectedTotal} plates · ${serviceTime(meal, timeZone)}`;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-label={`Show ${meal.name}`}
      className="flex flex-col gap-2 rounded-[1.375rem] border border-[#efe6da] bg-white px-4.5 py-4 text-left transition-shadow hover:shadow-[0_6px_18px_rgba(37,37,37,0.06)]"
    >
      <span className="flex items-center gap-2">
        <strong className="mr-auto font-display text-xl font-semibold text-charcoal">{meal.name}</strong>
        <Pill tone={phase.tone}>{phase.text}</Pill>
      </span>
      <span className="text-sm text-[#5b524a]">{line}</span>
      <span className="text-xs text-[#6b6158]">Cooking: {COOKING[meal.cooking.status].text}</span>
    </button>
  );
}

function TheDay({ meals, timeZone }: { meals: TodayMealView[]; timeZone: string }) {
  return (
    <section aria-labelledby="the-day" className="rounded-[1.75rem] border border-[#f3ece2] bg-cream px-5.5 py-5">
      <h2 id="the-day" className="mb-2 font-display text-xl font-semibold text-charcoal">
        The day
      </h2>
      <ul>
        {meals.map((m) => (
          <li key={m.mealTypeId} className="flex items-center gap-3 border-b border-[#efe6da] py-2.5">
            <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${phaseOf(m).dot}`} />
            <span className="min-w-0 flex-1">
              <strong className="block text-sm text-charcoal">{m.name}</strong>
              <span className="text-xs text-[#6b6158]">{m.closed ? "Closed" : serviceTime(m, timeZone)}</span>
            </span>
            <span className="text-sm font-semibold tabular-nums text-charcoal">{m.closed ? "—" : m.service?.phase === "ENDED" ? m.counts.collected : m.counts.expectedTotal}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-[#6b6158]">Plates to prepare, or collected for meals that are over.</p>
    </section>
  );
}
