import { PERMISSIONS, type PublicationSummaryResponse } from "@aaharvatika/shared";
import type { ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { linkClass } from "../../components/ui/styles";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { menusPath } from "../../features/menu-days/paths";
import { mealHistoryPath, publicationPath, publicationsPath, publishPath, withdrawPath } from "../../features/publishing/paths";
import { describePublishError } from "../../features/publishing/publish-errors";
import { formatInstant } from "../../features/publishing/publish-state";
import { useAllMealTypes, usePublication, usePublications } from "../../features/publishing/publishing.queries";
import { Pagination } from "../../features/students/Pagination";
import { useMess } from "../../routes/mess-context";

export const PAGE_SIZE = 20;
const link = linkClass;
const badge = "rounded-full px-2 py-0.5 text-xs font-medium";

/** History is read-only and needs an ACTIVE mess (the server refuses it otherwise). */
function HistoryGate({ children }: { children: (messId: string) => ReactNode }) {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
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
  return <>{children(messId)}</>;
}

function Failed({ error, retry, title }: { error: unknown; retry: () => void; title: string }) {
  return (
    <div className="space-y-3">
      <Alert tone="error" title={title}>
        {describePublishError(error).message}
      </Alert>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

const kindBadge = (kind: PublicationSummaryResponse["kind"]) =>
  kind === "PUBLISH" ? <Badge tone="success">Published</Badge> : <Badge tone="danger">Withdrawn</Badge>;

function countsText(p: PublicationSummaryResponse): string {
  return p.kind === "PUBLISH"
    ? `${p.createdCount} published · ${p.unchangedCount} unchanged · ${p.skippedCount} skipped`
    : `${p.createdCount} withdrawn · ${p.skippedCount} skipped`;
}

export function PublicationsPage() {
  return <HistoryGate>{(messId) => <Publications messId={messId} />}</HistoryGate>;
}

function Publications({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Math.trunc(Number(params.get("page"))) || 1);
  const list = usePublications(messId, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const clock = useAllMealTypes(messId);

  return (
    <div className="space-y-5">
      <nav aria-label="Publishing" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <Link to={menusPath(messId)} className={link}>
          ← Menu calendar
        </Link>
        <span className="ml-auto flex gap-4">
          <Link to={publishPath(messId)} className={link}>
            Publish menus
          </Link>
          <Link to={withdrawPath(messId)} className={link}>
            Withdraw menus
          </Link>
        </span>
      </nav>
      <PageHeader title="Publication history" description="Every publish and withdrawal, newest first. Published menus are never changed; each change is a new version." />

      {list.isPending || clock.isPending ? (
        <ListSkeleton label="Loading publication history…" rows={4} />
      ) : list.isError || clock.isError ? (
        <Failed
          title="Could not load the history"
          error={list.error ?? clock.error}
          retry={() => {
            if (list.isError) void list.refetch();
            if (clock.isError) void clock.refetch();
          }}
        />
      ) : list.data.total === 0 ? (
        <Alert tone="info" title="Nothing published yet">
          Publish menus to see them here.
        </Alert>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-lg border border-line bg-white shadow-card">
            {list.data.items.map((p) => (
              <li key={p.id} className="space-y-1 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {kindBadge(p.kind)}
                  <Link to={publicationPath(messId, p.id)} className={`${link} font-medium`}>
                    {formatMenuDate(p.from, "short")} – {formatMenuDate(p.to, "short")}
                  </Link>
                  <span className="ml-auto text-xs text-slate-600">
                    {formatInstant(p.createdAt, clock.data.timeZone)}
                    {p.publishedByName ? ` · ${p.publishedByName}` : ""}
                  </span>
                </div>
                <p className="text-slate-600">
                  {countsText(p)}
                  {p.kind === "PUBLISH" ? ` · ${p.templateName ? `Template: ${p.templateName}` : "No template"}` : ""}
                </p>
                {p.changeNote ? <p className="text-slate-700">“{p.changeNote}”</p> : null}
              </li>
            ))}
          </ul>
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={list.data.total}
            shown={list.data.items.length}
            onPage={(next) => {
              const p = new URLSearchParams(params);
              if (next <= 1) p.delete("page");
              else p.set("page", String(next));
              setParams(p);
            }}
          />
        </>
      )}
    </div>
  );
}

export function PublicationDetailPage() {
  const { publicationId = "" } = useParams();
  return <HistoryGate>{(messId) => <PublicationDetail key={publicationId} messId={messId} id={publicationId} />}</HistoryGate>;
}

function PublicationDetail({ messId, id }: { messId: string; id: string }) {
  const detail = usePublication(messId, id);
  const clock = useAllMealTypes(messId);

  const body = () => {
    if (detail.isPending || clock.isPending) return <ListSkeleton label="Loading the publication…" rows={3} />;
    if (detail.isError || clock.isError) {
      return (
        <Failed
          title="Could not load this publication"
          error={detail.error ?? clock.error}
          retry={() => {
            if (detail.isError) void detail.refetch();
            if (clock.isError) void clock.refetch();
          }}
        />
      );
    }
    const p = detail.data;
    return (
      <>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold sm:text-[1.65rem]">
              {p.kind === "PUBLISH" ? "Publication" : "Withdrawal"}: {formatMenuDate(p.from, "short")} – {formatMenuDate(p.to, "short")}
            </h1>
            {kindBadge(p.kind)}
          </div>
          <p className="text-sm text-slate-600">
            {formatInstant(p.createdAt, clock.data.timeZone)}
            {p.publishedByName ? ` by ${p.publishedByName}` : ""} · {countsText(p)}
          </p>
          {p.kind === "PUBLISH" ? (
            <p className="text-sm text-slate-600">
              {p.templateName ? `Template: ${p.templateName}` : "No template (single-day changes only)"} · {p.closedDays === "include" ? "Closed days included" : "Closed days skipped"}
            </p>
          ) : null}
          {p.changeNote ? <p className="text-sm text-slate-700">Change note: {p.changeNote}</p> : null}
        </div>
        <section aria-labelledby="versions-heading" className="space-y-2">
          <h2 id="versions-heading" className="text-lg font-semibold">
            {p.kind === "PUBLISH" ? "Versions published" : "Versions written"}
          </h2>
          {p.meals.length === 0 ? (
            <p className="text-sm text-slate-600">No versions.</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line bg-white shadow-card text-sm">
              {p.meals.map((m) => (
                <li key={`${m.date}|${m.mealTypeId}`} className="flex flex-wrap items-center gap-2 px-4 py-2">
                  <Link to={mealHistoryPath(messId, m.date, m.mealTypeId, m.version)} className={link}>
                    {m.mealTypeName} · {formatMenuDate(m.date, "short")} · version {m.version}
                  </Link>
                  {m.state === "WITHDRAWN" ? <Badge tone="danger">Withdrawn</Badge> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
        <p className="text-xs text-slate-600">A publication is a permanent record. Its menus cannot be edited; a later change is published as a new version.</p>
      </>
    );
  };

  return (
    <div className="space-y-5">
      <nav aria-label="Publishing" className="text-sm">
        <Link to={publicationsPath(messId)} className={link}>
          ← Publication history
        </Link>
      </nav>
      {body()}
    </div>
  );
}
