import { useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { PublishedMenuDay } from "../../features/kitchen/PublishedMenuDay";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { usePublicMenu } from "../../features/menu-share/menu-share.queries";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/** YYYY-MM-DD plus `days` (calendar arithmetic on the mess's own dates). */
function shift(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The student menu page: a mess's PUBLISHED menus, one week at a time, opened from the link the messwala
 * shares. No account and no sign-in; the server decides which mess the link opens and what is shown.
 */
export function PublicMenuPage() {
  const { token = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const from = params.get("from");
  const menu = usePublicMenu(token, from);
  const go = (next: string | null) => setParams(next ? { from: next } : {}, { replace: true });

  return (
    <main className="mx-auto min-h-screen max-w-6xl space-y-6 px-4 py-5 sm:px-6 sm:py-8">
      <header className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold uppercase tracking-wider text-brand-700">{menu.data?.mess.name ?? "Aaharvatika"}</p>
          <h1 className="text-2xl font-semibold text-charcoal">Menu</h1>
        </div>
      </header>

      {menu.isPending ? (
        <ListSkeleton label="Loading the menu…" rows={3} />
      ) : menu.isError ? (
        menu.error instanceof ApiError && menu.error.status === 404 ? (
          <Alert tone="info" title="This menu link is not active">
            The mess may have replaced or turned off this link. Ask your mess for the current one.
          </Alert>
        ) : (
          <div className="space-y-3">
            <Alert tone="error" title="Could not load the menu">
              {describeError(menu.error).message}
            </Alert>
            <Button onClick={() => void menu.refetch()}>Try again</Button>
          </div>
        )
      ) : (
        <>
          <nav aria-label="Weeks" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-2 shadow-card">
            <Button size="sm" variant="ghost" disabled={menu.data.range.from <= menu.data.range.earliest} onClick={() => go(shift(menu.data.range.from, -7))}>
              Previous week
            </Button>
            <Button size="sm" disabled={menu.data.range.from === menu.data.businessDate} onClick={() => go(null)}>
              This week
            </Button>
            <Button size="sm" variant="ghost" disabled={menu.data.range.to >= menu.data.range.latest} onClick={() => go(shift(menu.data.range.from, 7))}>
              Next week
            </Button>
            <p className="w-full px-1 text-sm text-slate-600 sm:ml-auto sm:w-auto">
              {formatMenuDate(menu.data.range.from, "short")} – {formatMenuDate(menu.data.range.to, "short")} · times in the mess's time zone
            </p>
          </nav>
          <p className="text-sm text-slate-600">Only published menus are shown. A menu is final 30 minutes before its service starts.</p>
          {menu.data.days.map((day) => (
            <PublishedMenuDay key={day.date} day={day} businessDate={menu.data.businessDate} timeZone={menu.data.timeZone} />
          ))}
        </>
      )}
    </main>
  );
}
