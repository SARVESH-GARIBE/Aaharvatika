import type { PublishedDayView, PublishedMealView, PublishedMenusResponse } from "@aaharvatika/shared";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { linkClass } from "../../components/ui/styles";
import { useMe } from "../../features/auth/auth.hooks";
import { BillingHeader, Pill, type PillTone } from "../../features/billing/look";
import { useKitchenMenus } from "../../features/kitchen/kitchen.queries";
import { KITCHEN_REFUSALS } from "../../features/kitchen/kitchen-refusals";
import { kitchenSummary, mealClosed, serviceStatus } from "../../features/kitchen/menu-status";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { closureText } from "../../features/publishing/PreviewView";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/** Today and the next six days of PUBLISHED menus for the kitchen's own mess, refreshed every minute. */
export function KitchenMenuPage() {
  const menus = useKitchenMenus();
  const isMesswala = (useMe().data?.memberships ?? []).some((m) => m.role === "MESSWALA");

  if (menus.isPending) return <ListSkeleton label="Loading menus…" rows={3} />;
  if (menus.isError) {
    const refusal = menus.error instanceof ApiError ? KITCHEN_REFUSALS[menus.error.code] : undefined;
    if (refusal) {
      return (
        <div className="space-y-3">
          <Alert tone={menus.error instanceof ApiError && menus.error.code === "NOT_FOUND" ? "info" : "warning"} title={refusal.title}>
            {refusal.text}
          </Alert>
          {isMesswala ? (
            <Link to="/" className={linkClass}>
              Go to the Messwala Panel
            </Link>
          ) : null}
        </div>
      );
    }
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load menus">
          {describeError(menus.error).message}
        </Alert>
        <Button onClick={() => void menus.refetch()}>Try again</Button>
      </div>
    );
  }
  return <Menus data={menus.data} />;
}

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short" });

type Look = { chip: string; tone: PillTone; dot: string; quiet: boolean };

function lookOf(day: PublishedDayView, meal: PublishedMealView): Look {
  if (mealClosed(day, meal.mealTypeId)) return { chip: "Closed", tone: "stone", dot: "bg-[#b9ad9f]", quiet: true };
  switch (meal.service.phase) {
    case "OPEN":
      return { chip: "Can change", tone: "amber", dot: "bg-[#d39a3a]", quiet: false };
    case "LOCKED":
      return { chip: "Final", tone: "leaf", dot: "bg-leaf", quiet: false };
    case "IN_SERVICE":
      return { chip: "Serving now", tone: "leaf", dot: "bg-leaf", quiet: false };
    case "ENDED":
      return { chip: "Served", tone: "stone", dot: "bg-[#b9ad9f]", quiet: true };
  }
}

function Menus({ data }: { data: PublishedMenusResponse }) {
  const [picked, setPicked] = useState<string | null>(null);
  const day = data.days.find((d) => d.date === picked) ?? data.days.find((d) => d.date === data.businessDate) ?? data.days[0];
  const summary = kitchenSummary(data);
  return (
    <div className="space-y-6">
      <BillingHeader title="Published menus" description="Today and the next six days. Final 30 minutes before service." />

      {data.days.length > 0 ? (
        <div role="group" aria-label="Day" className="grid grid-cols-4 gap-2.5 sm:grid-cols-7">
          {data.days.map((d) => {
            const on = d === day;
            const isToday = d.date === data.businessDate;
            return (
              <button
                key={d.date}
                type="button"
                aria-pressed={on}
                aria-label={formatMenuDate(d.date)}
                onClick={() => setPicked(d.date)}
                className={`flex min-h-[5.75rem] flex-col items-center justify-center gap-1.5 rounded-[1.25rem] text-charcoal transition-colors ${on ? "border-2 border-brand-600 bg-[#fcf2ef]" : "border border-[#efe6da] bg-white hover:bg-cream"}`}
              >
                <span className={`text-xs font-semibold ${isToday ? "text-brand-700" : "text-[#6b6158]"}`}>{isToday ? "Today" : weekdayOf(d.date)}</span>
                <span className="font-display text-[1.625rem] leading-none font-semibold">{Number(d.date.slice(8))}</span>
                <span aria-hidden="true" className="flex h-1.5 justify-center gap-1">
                  {d.meals.map((m) => (
                    <span key={m.mealTypeId} className={`size-1.5 rounded-full ${lookOf(d, m).dot}`} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        {day ? <Day day={day} isToday={day.date === data.businessDate} timeZone={data.timeZone} /> : <p className="text-sm text-[#5b524a]">Nothing has been published yet.</p>}
        <aside className="min-w-0 space-y-5">
          <section aria-labelledby="glance" className="flex flex-col gap-3 rounded-[1.75rem] border border-[#efe6da] bg-white px-5.5 py-5">
            <h2 id="glance" className="font-display text-xl font-semibold text-charcoal">
              Today at a glance
            </h2>
            <dl className="grid grid-cols-2 gap-2.5">
              <div className="rounded-[1.125rem] bg-cream px-3.5 py-3">
                <dt className="text-xs text-[#6b6158]">Published today</dt>
                <dd className="mt-1 font-display text-[1.75rem] font-semibold text-charcoal">{summary.todayCount}</dd>
              </div>
              <div className="rounded-[1.125rem] bg-[#e3efe0] px-3.5 py-3">
                <dt className="text-xs text-leaf">Final today</dt>
                <dd className="mt-1 font-display text-[1.75rem] font-semibold text-leaf-dark">{summary.todayFinal}</dd>
              </div>
            </dl>
            <div className="rounded-[1.125rem] border border-[#efe6da] px-3.5 py-3">
              <p className="text-xs text-[#6b6158]">Next to become final</p>
              <p className="mt-1 text-base font-semibold text-charcoal">{summary.nextFinal ? `${summary.nextFinal.meal} at ${summary.nextFinal.at}` : "Nothing waiting"}</p>
            </div>
          </section>
          <section aria-labelledby="labels" className="flex flex-col gap-2 rounded-[1.75rem] border border-[#f3ece2] bg-cream px-5.5 py-4.5">
            <h2 id="labels" className="text-[0.9375rem] font-semibold text-charcoal">
              What the labels mean
            </h2>
            <p className="flex items-center gap-2.5 text-[0.8125rem] text-[#5b524a]">
              <Pill tone="leaf">Final</Pill>Won't change. Cook this.
            </p>
            <p className="flex items-center gap-2.5 text-[0.8125rem] text-[#5b524a]">
              <Pill tone="amber">Can change</Pill>The messwala can still edit it.
            </p>
            <p className="flex items-center gap-2.5 text-[0.8125rem] text-[#5b524a]">
              <Pill tone="stone">Closed</Pill>No service. Nothing to cook.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Day({ day, isToday, timeZone }: { day: PublishedDayView; isToday: boolean; timeZone: string }) {
  const headingId = `published-${day.date}`;
  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 id={headingId} className="font-display text-2xl font-semibold text-charcoal">
          {formatMenuDate(day.date)}
        </h2>
        {isToday ? <Pill tone="dark">Today</Pill> : null}
      </div>
      {day.closure ? <p className="rounded-2xl bg-[#fdf6e9] px-4 py-2.5 text-sm text-[#845a15]">{closureText(day.closure)}</p> : null}
      {day.meals.length === 0 ? (
        <p className="rounded-[1.5rem] border border-dashed border-[#e4d8c8] bg-white px-5 py-6 text-sm text-[#5b524a]">Nothing has been published for this day yet.</p>
      ) : (
        <ul className="space-y-3.5">
          {day.meals.map((meal) => (
            <MealCard key={meal.mealTypeId} day={day} meal={meal} timeZone={timeZone} />
          ))}
        </ul>
      )}
    </section>
  );
}

function MealCard({ day, meal, timeZone }: { day: PublishedDayView; meal: PublishedMealView; timeZone: string }) {
  const look = lookOf(day, meal);
  const closed = mealClosed(day, meal.mealTypeId);
  // A meal the mess closed after publishing is not prepared or collected: say so instead of its service status.
  const status = closed ? "Closed — no service" : serviceStatus(meal, day.date, timeZone).text;
  return (
    <li
      aria-label={`${meal.name}, ${formatMenuDate(day.date, "short")}`}
      className={`flex flex-col gap-3 rounded-[1.5rem] px-5 py-4.5 ${closed ? "border border-dashed border-[#e4d8c8] bg-[#fdfbf7]" : "border border-[#efe6da] bg-white"}`}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 className="mr-auto font-display text-[1.375rem] font-semibold text-charcoal">
          {meal.name} <span className="font-sans text-sm font-medium text-[#6b6158]">· {status}</span>
        </h3>
        <Pill tone={look.tone} className="px-3 text-[0.8125rem]">
          {look.chip}
        </Pill>
      </div>
      {closed ? null : (
        <ul aria-label={`${meal.name} items`} className={`grid gap-2 sm:grid-cols-2 xl:grid-cols-3 ${look.quiet ? "opacity-80" : ""}`}>
          {meal.items.map((item) => (
            <li key={item.id} className="rounded-2xl bg-cream px-3.5 py-2.5">
              <strong className="block text-[0.9375rem] text-charcoal">{item.name}</strong>
              {item.description ? <span className="block text-xs text-[#6b6158]">{item.description}</span> : null}
              {item.note ? <span className="block text-xs text-[#845a15]">{item.note}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {meal.note ? <p className="text-sm text-[#5b524a]">Note: {meal.note}</p> : null}
    </li>
  );
}
