import { PERMISSIONS } from "@aaharvatika/shared";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { PublishedMenuDay } from "../../features/kitchen/PublishedMenuDay";
import { formatMenuDate, isMenuDate, shiftDate } from "../../features/menu-days/day-state";
import { menusPath } from "../../features/menu-days/paths";
import { describePublishError } from "../../features/publishing/publish-errors";
import { usePublishedMenus } from "../../features/publishing/publishing.queries";
import { useActiveMealTypes } from "../../features/templates/templates.queries";
import { useMess } from "../../routes/mess-context";

/**
 * What students and the kitchen see: the mess's PUBLISHED menus, one week at a time, read-only. Same allow-listed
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
  // With no date in the address the week starts at the server's "today" in the mess's time zone (never the browser's).
  const clock = useActiveMealTypes(messId, explicitFrom === null);
  const from = explicitFrom ?? clock.data?.businessDate ?? null;
  const menu = usePublishedMenus(messId, from ? { from, to: shiftDate(from, 6) } : null);
  const go = (next: string | null) => setParams(next ? { from: next } : {}, { replace: true });
  const failed = clock.isError ? clock.error : menu.isError ? menu.error : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Published menu"
        description="Exactly what the kitchen and your students see. Read-only: drafts and unpublished changes never appear here."
        actions={
          <Link to={menusPath(messId, from ?? undefined)} className={buttonClass("secondary")}>
            Edit in the menu calendar
          </Link>
        }
      />
      {failed ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load the published menu">
            {describePublishError(failed).message}
          </Alert>
          <Button onClick={() => void (clock.isError ? clock.refetch() : menu.refetch())}>Try again</Button>
        </div>
      ) : !menu.data ? (
        <ListSkeleton label="Loading the published menu…" rows={3} />
      ) : (
        <>
          <nav aria-label="Weeks" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-2 shadow-card">
            <Button size="sm" variant="ghost" onClick={() => go(shiftDate(menu.data.days[0]?.date ?? from!, -7))}>
              Previous week
            </Button>
            <Button size="sm" disabled={explicitFrom === null || explicitFrom === menu.data.businessDate} onClick={() => go(null)}>
              This week
            </Button>
            <Button size="sm" variant="ghost" onClick={() => go(shiftDate(menu.data.days[0]?.date ?? from!, 7))}>
              Next week
            </Button>
            <p className="w-full px-1 text-sm text-slate-600 sm:ml-auto sm:w-auto">
              {formatMenuDate(from!, "short")} – {formatMenuDate(shiftDate(from!, 6), "short")} · times in the mess's time zone ({menu.data.timeZone})
            </p>
          </nav>
          <p className="text-sm text-slate-600">A published menu can still change until 30 minutes before its service starts; then it is final.</p>
          {menu.data.days.map((day) => (
            <PublishedMenuDay key={day.date} day={day} businessDate={menu.data.businessDate} timeZone={menu.data.timeZone} serviceTimes />
          ))}
        </>
      )}
    </div>
  );
}
