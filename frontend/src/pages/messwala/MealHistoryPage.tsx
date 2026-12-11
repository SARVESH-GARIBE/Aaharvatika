import { PERMISSIONS, type MealVersionResponse, type MealVersionSummary } from "@aaharvatika/shared";
import { useId } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { backLinkClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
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
import { diffSummary, diffVersions, parseCompare, type ItemChange, type ItemField } from "../../features/publishing/version-diff";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";
import { ArrowLeftIcon } from "../../components/ui/icons";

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
  const [params] = useSearchParams();
  const compareParam = params.get("compare");
  const compare = parseCompare(compareParam);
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
        <Link to={menuDayPath(messId, date)} className={backLinkClass} aria-label={`Back to ${formatMenuDate(date)}`} title={`Back to ${formatMenuDate(date)}`}>
          <ArrowLeftIcon className="size-4" />
        </Link>
      </nav>
      <PageHeader title={<>{name} · {formatMenuDate(date)}</>} />

      {list.data.items.length === 0 ? (
        <Alert tone="info" title="Never published">
          Nothing has been published for this meal on this date.
        </Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <ol aria-label="Versions" className="divide-y divide-line self-start rounded-xl border border-line bg-white shadow-card text-sm">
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
          {selected !== null && compareParam !== null ? (
            <VersionCompare messId={messId} date={date} mealTypeId={mealTypeId} a={selected} b={compare} list={list.data.items} timeZone={timeZone} />
          ) : selected !== null ? (
            <VersionDetail messId={messId} date={date} mealTypeId={mealTypeId} version={selected} timeZone={timeZone} list={list.data.items} />
          ) : (
            <p className="text-sm text-slate-600">Choose a version to see exactly what was published.</p>
          )}
        </div>
      )}
    </div>
  );
}

function VersionDetail({ messId, date, mealTypeId, version, timeZone, list }: { messId: string; date: string; mealTypeId: string; version: number; timeZone: string; list: MealVersionSummary[] }) {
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
    <article aria-labelledby="version-heading" className="space-y-3 rounded-xl border border-line bg-white shadow-card p-4 sm:p-5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="version-heading" className="text-base font-semibold">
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
      {v.state === "PUBLISHED" ? <ComparePicker messId={messId} date={date} mealTypeId={mealTypeId} version={v.version} list={list} /> : null}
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

/** Choose another PUBLISHED version of this meal to compare with (withdrawals have no menu to compare). */
function ComparePicker({ messId, date, mealTypeId, version, list }: { messId: string; date: string; mealTypeId: string; version: number; list: MealVersionSummary[] }) {
  const navigate = useNavigate();
  const id = useId();
  const others = list.filter((v) => v.state === "PUBLISHED" && v.version !== version);
  if (others.length === 0) return <p className="text-slate-600">This is the only published version, so there is nothing to compare it with.</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className={labelClass}>
        Compare with
      </label>
      <select
        id={id}
        value=""
        onChange={(event) => void navigate(`${mealHistoryPath(messId, date, mealTypeId, version)}?compare=${event.target.value}`)}
        className={`${inputClass} min-h-9 w-auto py-0 pr-8`}
      >
        <option value="" disabled>
          Choose a version
        </option>
        {others.map((o) => (
          <option key={o.version} value={o.version}>
            Version {o.version}
            {o.version < version ? " (older)" : " (newer)"}
          </option>
        ))}
      </select>
    </div>
  );
}

const FIELD_TEXT: Record<ItemField, string> = { name: "name", description: "description", note: "note" };
const CHANGE_STYLE = {
  added: "border-l-4 border-success-600 bg-success-50",
  removed: "border-l-4 border-red-500 bg-red-50",
  modified: "border-l-4 border-warning-500 bg-warning-50",
  same: "border-l-4 border-transparent",
} as const;

/**
 * Two published versions of one meal side by side, older on the left. Both are read through the existing
 * version endpoint (immutable snapshots); the comparison happens here and changes nothing.
 */
function VersionCompare(props: { messId: string; date: string; mealTypeId: string; a: number; b: number | null; list: MealVersionSummary[]; timeZone: string }) {
  const { messId, date, mealTypeId, a, b, list, timeZone } = props;
  const back = mealHistoryPath(messId, date, mealTypeId, a);
  const known = (n: number) => list.find((v) => v.version === n);
  const problem =
    b === null
      ? "That is not a version number."
      : a === b
        ? "Choose two different versions to compare."
        : !known(a) || !known(b)
          ? `Version ${!known(a) ? a : b} does not exist for this meal.`
          : known(a)!.state !== "PUBLISHED" || known(b)!.state !== "PUBLISHED"
            ? `Version ${known(a)!.state !== "PUBLISHED" ? a : b} withdrew the menu, so it has no menu to compare. Choose a published version.`
            : null;
  const older = useMealVersion(messId, date, mealTypeId, problem ? null : Math.min(a, b!));
  const newer = useMealVersion(messId, date, mealTypeId, problem ? null : Math.max(a, b!));

  const backLink = (
    <Link to={back} className={link}>
      Back to version {a}
    </Link>
  );
  if (problem) {
    return (
      <div className="space-y-3">
        <Alert tone="info" title="Cannot compare">
          {problem}
        </Alert>
        {backLink}
      </div>
    );
  }
  if (older.isPending || newer.isPending) return <ListSkeleton label="Loading the two versions…" rows={2} />;
  if (older.isError || newer.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load the versions">
          {describePublishError(older.error ?? newer.error).message}
        </Alert>
        <Button
          onClick={() => {
            if (older.isError) void older.refetch();
            if (newer.isError) void newer.refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  const d = diffVersions(older.data, newer.data);
  return (
    <section aria-labelledby="compare-heading" className="space-y-4 rounded-xl border border-line bg-white p-5 text-sm shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="compare-heading" className="text-base font-semibold">
          Version {d.older.version} → version {d.newer.version}
        </h2>
        {backLink}
      </div>
      {d.identical ? (
        <Alert tone="info" title="Same menu">
          These versions serve exactly the same menu{d.sourceChanged || d.nameChanged ? "; only the details below differ" : ""}.
        </Alert>
      ) : (
        <p className="font-medium" aria-label="Summary of changes">
          {diffSummary(d)}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <CompareColumn label="Older" v={d.older} timeZone={timeZone} changes={d.items.filter((c) => c.kind !== "added")} side="older" />
        <CompareColumn label="Newer" v={d.newer} timeZone={timeZone} changes={d.items.filter((c) => c.kind !== "removed")} side="newer" />
      </div>
    </section>
  );
}

function CompareColumn({ label, v, timeZone, changes, side }: { label: "Older" | "Newer"; v: MealVersionResponse; timeZone: string; changes: ItemChange[]; side: "older" | "newer" }) {
  const source = sourceText(v.source);
  return (
    <article aria-label={`${label}: version ${v.version}`} className="space-y-2 rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={label === "Older" ? "neutral" : "brand"}>{label}</Badge>
        <span className="font-semibold">
          {v.mealTypeName} · version {v.version}
        </span>
      </div>
      <p className="text-slate-600">
        Published {formatInstant(v.publishedAt, timeZone)}
        {v.publishedByName ? ` by ${v.publishedByName}` : ""}
        {source ? ` · ${source}` : ""}
      </p>
      <ul aria-label={`Items in version ${v.version}`} className="space-y-1">
        {changes.length === 0 ? <li className="text-slate-600">No items.</li> : null}
        {changes.map((c, i) => {
          const item = c.kind === "added" || c.kind === "removed" ? c.item : side === "older" ? c.older : c.newer;
          const tag = c.kind === "added" ? "Added" : c.kind === "removed" ? "Removed" : c.kind === "modified" ? `Changed: ${c.fields.map((f) => FIELD_TEXT[f]).join(", ")}` : null;
          return (
            <li key={i} className={`rounded-sm px-2 py-1 ${CHANGE_STYLE[c.kind]}`}>
              <span className={c.kind === "removed" ? "line-through decoration-red-400" : ""}>
                <span className="font-medium">{item.name}</span>
                {item.description ? ` — ${item.description}` : ""}
                {item.note ? <span className="text-slate-600"> ({item.note})</span> : null}
              </span>
              {tag ? <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-slate-700">{tag}</span> : null}
            </li>
          );
        })}
      </ul>
      <p className={v.note ? "text-slate-700" : "text-slate-500"}>Note: {v.note ?? "none"}</p>
      {v.changeNote ? <p className="text-slate-700">Change note: “{v.changeNote}”</p> : null}
    </article>
  );
}
