import { PERMISSIONS, type PublishedDayView } from "@aaharvatika/shared";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, cardClass, inputClass, labelClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { mealClosed } from "../../features/kitchen/menu-status";
import { PublishedMenuDay } from "../../features/kitchen/PublishedMenuDay";
import { formatMenuDate, isMenuDate, shiftDate } from "../../features/menu-days/day-state";
import { menusPath } from "../../features/menu-days/paths";
import { describePublishError } from "../../features/publishing/publish-errors";
import { usePublishedMenus } from "../../features/publishing/publishing.queries";
import { useActiveMealTypes } from "../../features/templates/templates.queries";
import { useMess } from "../../routes/mess-context";

/**
 * What students and the kitchen see: the mess's PUBLISHED menus, read-only. This week by default (today in full,
 * the other days as published or not); "See menus" shows any week in full. Same allow-listed
 * server read and the same cards as the kitchen; editing stays on the menu calendar.
 */
export function PublishedMenuPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (membership.messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be viewed while a mess is suspended.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="info" title="This mess is not active yet">
        Nothing has been published: menus can be published once the mess is approved.
      </Alert>
    );
  }
  return <Week messId={membership.messId} />;
}

function Week({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const fromParam = params.get("from");
  const explicitFrom = fromParam && isMenuDate(fromParam) ? fromParam : null;
  // "See menus": every day of the chosen week in full, any week by date. Otherwise this week, today first.
  const browsing = params.get("view") === "all" || explicitFrom !== null;
  // The meal types name each day's rows, and give the server's "today" in the mess's time zone (never the browser's).
  const types = useActiveMealTypes(messId);
  const from = explicitFrom ?? types.data?.businessDate ?? null;
  const menu = usePublishedMenus(messId, from ? { from, to: shiftDate(from, 6) } : null);
  const failed = types.isError && explicitFrom === null ? types.error : menu.isError ? menu.error : null;
  const browse = (next: string | null) => setParams(next ? { from: next } : { view: "all" }, { replace: true });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Published menu"
        actions={
          <>
            {browsing ? (
              <Button size="sm" onClick={() => setParams({}, { replace: true })}>
                This week
              </Button>
            ) : (
              <Button size="sm" onClick={() => browse(null)}>
                See menus
              </Button>
            )}
            <Link to={menusPath(messId, from ?? undefined)} className={buttonClass("secondary", "sm")}>
              Edit in the menu calendar
            </Link>
          </>
        }
      />
      {failed ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load the published menu">
            {describePublishError(failed).message}
          </Alert>
          <Button onClick={() => void (types.isError ? types.refetch() : menu.refetch())}>Try again</Button>
        </div>
      ) : !menu.data ? (
        <ListSkeleton label="Loading the published menu…" rows={3} />
      ) : browsing ? (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="published-week" className={labelClass}>
                Week from
              </label>
              <DateInput id="published-week" type="date" value={from ?? ""} onChange={(e) => isMenuDate(e.target.value) && browse(e.target.value)} className={`${inputClass} w-auto`} />
            </div>
          </div>
          {menu.data.days.map((day) => (
            <PublishedMenuDay key={day.date} day={day} businessDate={menu.data.businessDate} timeZone={menu.data.timeZone} serviceTimes />
          ))}
        </>
      ) : (
        <>
          {menu.data.days[0] ? <PublishedMenuDay day={menu.data.days[0]} businessDate={menu.data.businessDate} timeZone={menu.data.timeZone} serviceTimes /> : null}
          <WeekStatus days={menu.data.days.slice(1)} mealTypes={(types.data?.items ?? []).filter((t) => !t.archived)} />
        </>
      )}
    </div>
  );
}

/** The rest of the week at a glance: each date and whether each meal is published. */
function WeekStatus({ days, mealTypes }: { days: PublishedDayView[]; mealTypes: Array<{ id: string; name: string }> }) {
  if (days.length === 0) return null;
  return (
    <section aria-labelledby="week-heading" className={`${cardClass} p-4 sm:p-5`}>
      <h2 id="week-heading" className="mb-2 text-base font-semibold">
        This week
      </h2>
      <ul aria-label="This week" className="divide-y divide-line">
        {days.map((day) => {
          // Published meals of other types (custom ones) are listed too, after the active types.
          const extra = day.meals.filter((m) => !mealTypes.some((t) => t.id === m.mealTypeId)).map((m) => ({ id: m.mealTypeId, name: m.name }));
          return (
            <li key={day.date} aria-label={formatMenuDate(day.date)} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2.5 text-sm">
              <span className="w-32 shrink-0 font-medium">{formatMenuDate(day.date, "short")}</span>
              <span className="flex flex-wrap gap-1.5">
                {[...mealTypes, ...extra].map((t) => {
                  const published = day.meals.some((m) => m.mealTypeId === t.id);
                  const closed = mealClosed(day, t.id);
                  return (
                    <Badge key={t.id} tone={closed ? "warning" : published ? "success" : "neutral"}>
                      {t.name}: {closed ? "Closed" : published ? "Published" : "Not published"}
                    </Badge>
                  );
                })}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
