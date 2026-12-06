import { PERMISSIONS, type MealVersionSummary } from "@aaharvatika/shared";
import { Link, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { linkClass } from "../../components/ui/styles";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { formatMenuDate, isMenuDate } from "../../features/menu-days/day-state";
import { menuDayPath } from "../../features/menu-days/paths";
import { mealHistoryPath, publicationPath } from "../../features/publishing/paths";
import { describePublishError } from "../../features/publishing/publish-errors";
import { formatInstant } from "../../features/publishing/publish-state";
import { useAllMealTypes, useMealVersion, useMealVersions } from "../../features/publishing/publishing.queries";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";

const link = linkClass;
const badge = "rounded-full px-2 py-0.5 text-xs font-medium";

export function MealHistoryPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  const { date = "", mealTypeId = "", version: versionParam } = useParams();

  if (!can(role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be viewed while a mess is suspended.
      </Alert>
    );
  }
  if (messStatus !== "ACTIVE") {
    return (
      <Alert tone="info" title="This mess is not active yet">
        Nothing has been published: menus can be published once the mess is approved.
      </Alert>
    );
  }
  const version = versionParam === undefined ? null : /^[1-9]\d{0,6}$/.test(versionParam) ? Number(versionParam) : NaN;
  if (!isMenuDate(date) || Number.isNaN(version)) return <NotFound message="That version does not exist." />;
  return <History key={`${date}|${mealTypeId}`} messId={messId} date={date} mealTypeId={mealTypeId} selected={version} />;
}

const stateBadge = (state: MealVersionSummary["state"]) =>
  state === "PUBLISHED" ? <Badge tone="success">Published</Badge> : <Badge tone="danger">Withdrawn</Badge>;

const sourceText = (source: MealVersionSummary["source"]) => (source === "OVERRIDE" ? "Changed for this day" : source === "TEMPLATE" ? "From template" : null);

function History({ messId, date, mealTypeId, selected }: { messId: string; date: string; mealTypeId: string; selected: number | null }) {
  const list = useMealVersions(messId, date, mealTypeId);
  const clock = useAllMealTypes(messId);
  const name = clock.data?.items.find((t) => t.id === mealTypeId)?.name ?? "Meal";

  if (list.isPending || clock.isPending) return <ListSkeleton label="Loading the version history…" rows={3} />;
  if (list.isError || clock.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load the version history">
          {describePublishError(list.error ?? clock.error).message}
        </Alert>
        <Button
          onClick={() => {
            if (list.isError) void list.refetch();
            if (clock.isError) void clock.refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  const timeZone = clock.data.timeZone;
  const latest = list.data.items[0]?.version ?? null;

  return (
    <div className="space-y-5">
      <nav aria-label="Dates" className="text-sm">
        <Link to={menuDayPath(messId, date)} className={link}>
          ← {formatMenuDate(date)}
        </Link>
      </nav>
      <PageHeader title={<>{name} · {formatMenuDate(date)}</>} description="Every published version of this meal, newest first. Versions are permanent and cannot be edited." />

      {list.data.items.length === 0 ? (
        <Alert tone="info" title="Never published">
          Nothing has been published for this meal on this date.
        </Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <ol aria-label="Versions" className="divide-y divide-line self-start rounded-lg border border-line bg-white shadow-card text-sm">
            {list.data.items.map((v) => (
              <li key={v.version} className={`space-y-1 px-4 py-3 ${v.version === selected ? "bg-brand-50" : ""}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={mealHistoryPath(messId, date, mealTypeId, v.version)} className={`${link} font-medium`} aria-current={v.version === selected ? "page" : undefined}>
                    Version {v.version}
                  </Link>
                  {stateBadge(v.state)}
                  {v.version === latest ? <span className={`${badge} bg-charcoal text-white`}>Current</span> : null}
                </div>
                <p className="text-slate-600">
                  {formatInstant(v.publishedAt, timeZone)}
                  {v.publishedByName ? ` · ${v.publishedByName}` : ""}
                  {v.state === "PUBLISHED" ? ` · ${v.itemCount} ${v.itemCount === 1 ? "item" : "items"}` : ""}
                </p>
                {v.changeNote ? <p className="text-slate-700">“{v.changeNote}”</p> : null}
              </li>
            ))}
          </ol>
          {selected !== null ? (
            <VersionDetail messId={messId} date={date} mealTypeId={mealTypeId} version={selected} timeZone={timeZone} />
          ) : (
            <p className="text-sm text-slate-600">Choose a version to see exactly what was published.</p>
          )}
        </div>
      )}
    </div>
  );
}

function VersionDetail({ messId, date, mealTypeId, version, timeZone }: { messId: string; date: string; mealTypeId: string; version: number; timeZone: string }) {
  const detail = useMealVersion(messId, date, mealTypeId, version);
  if (detail.isPending) return <ListSkeleton label="Loading the version…" rows={2} />;
  if (detail.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load this version">
          {describePublishError(detail.error).message}
        </Alert>
        <Button onClick={() => void detail.refetch()}>Try again</Button>
      </div>
    );
  }
  const v = detail.data;
  const source = sourceText(v.source);
  return (
    <article aria-labelledby="version-heading" className="space-y-3 rounded-lg border border-line bg-white shadow-card p-5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="version-heading" className="text-lg font-semibold">
          {v.mealTypeName} · version {v.version}
        </h2>
        {stateBadge(v.state)}
      </div>
      <p className="text-slate-600">
        {formatInstant(v.publishedAt, timeZone)}
        {v.publishedByName ? ` by ${v.publishedByName}` : ""}
        {source ? ` · ${source}` : ""}
        {v.previousVersion ? ` · replaced version ${v.previousVersion}` : ""}
      </p>
      {v.state === "WITHDRAWN" ? (
        <p className="rounded-md bg-canvas px-3.5 py-2.5 text-slate-700">This version withdrew the menu: from then on nothing was published for this meal.</p>
      ) : (
        <div>
          <ul className="list-disc space-y-0.5 pl-5">
            {v.items.map((item) => (
              <li key={item.id}>
                <span className="font-medium">{item.name}</span>
                {item.description ? ` — ${item.description}` : ""}
                {item.note ? <span className="text-slate-600"> ({item.note})</span> : null}
              </li>
            ))}
          </ul>
          {v.note ? <p className="mt-1 text-slate-600">Note: {v.note}</p> : null}
        </div>
      )}
      {v.changeNote ? <p className="text-slate-700">Change note: {v.changeNote}</p> : null}
      <p className="text-xs text-slate-600">
        Published versions cannot be edited. To serve this menu again, open{" "}
        <Link to={menuDayPath(messId, date)} className={link}>
          the day
        </Link>{" "}
        and use “Use a published version” (while the meal is not final), then publish.
      </p>
      <Link to={publicationPath(messId, v.publicationId)} className={link}>
        View the publication
      </Link>
    </article>
  );
}
