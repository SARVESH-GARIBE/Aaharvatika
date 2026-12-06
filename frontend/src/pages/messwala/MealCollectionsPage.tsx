import { PERMISSIONS, type MealCollectionView, type MealTypeListResponse } from "@aaharvatika/shared";
import { useId, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ClipboardCheckIcon } from "../../components/ui/icons";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { describeCollectionError } from "../../features/meals/collection-errors";
import { useMealCollection, useMealCollections } from "../../features/meals/meals.queries";
import { collectionPath, collectionsPath } from "../../features/meals/paths";
import { VoidCollectionDialog } from "../../features/meals/VoidCollectionDialog";
import { formatMenuDate, formatTimeIn, isMenuDate, shiftDate } from "../../features/menu-days/day-state";
import { mealHistoryPath } from "../../features/publishing/paths";
import { formatInstant } from "../../features/publishing/publish-state";
import { useAllMealTypes } from "../../features/publishing/publishing.queries";
import { useMess } from "../../routes/mess-context";

/** Meal collections need `meals:view` and an ACTIVE mess (the server refuses them otherwise). */
function CollectionsGate({ children }: { children: (messId: string, mayVoid: boolean) => ReactNode }) {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.MEALS_VIEW)) {
    return (
      <Alert tone="info" title="Meal collections">
        Your role cannot view meal collections.
      </Alert>
    );
  }
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Meal collections cannot be viewed while a mess is suspended.
      </Alert>
    );
  }
  if (messStatus !== "ACTIVE") {
    return (
      <Alert tone="info" title="This mess is not active yet">
        Meals can be collected once the mess is approved.
      </Alert>
    );
  }
  return <>{children(messId, can(role, PERMISSIONS.MEALS_VOID))}</>;
}

function Failed({ error, retry, title }: { error: unknown; retry: () => void; title: string }) {
  const failure = describeCollectionError(error);
  return (
    <div className="space-y-3">
      <Alert tone="error" title={title}>
        {failure.message}
        {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
      </Alert>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

const collectionBadges = (c: Pick<MealCollectionView, "attempt" | "void">) => (
  <>
    {c.void ? <Badge tone="danger">Voided</Badge> : <Badge tone="success">Counts</Badge>}
    {c.attempt > 1 ? <Badge tone="brand">Collected again (#{c.attempt})</Badge> : null}
  </>
);

// ── History ─────────────────────────────────────────────────────────────────────────────────────────────

export function MealCollectionsPage() {
  return <CollectionsGate>{(messId) => <Collections messId={messId} />}</CollectionsGate>;
}

function Collections({ messId }: { messId: string }) {
  const clock = useAllMealTypes(messId);
  const [params, setParams] = useSearchParams();
  const asked = params.get("date");
  const date = asked && isMenuDate(asked) ? asked : (clock.data?.businessDate ?? "");
  const meal = params.get("meal");
  const mealTypeId = meal && clock.data?.items.some((t) => t.id === meal) ? meal : undefined;
  const list = useMealCollections(messId, date, mealTypeId, clock.isSuccess);

  const setFilter = (next: { date?: string; mealTypeId?: string | undefined }) => {
    const p = new URLSearchParams(params);
    if (next.date !== undefined) {
      if (next.date === clock.data?.businessDate) p.delete("date");
      else p.set("date", next.date);
    }
    if ("mealTypeId" in next) {
      if (next.mealTypeId) p.set("meal", next.mealTypeId);
      else p.delete("meal");
    }
    setParams(p);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Meals"
        title="Meal collections"
        description="Every meal the kitchen recorded, by date. A voided collection stays in the history; it just no longer counts."
      />
      {clock.isPending ? (
        <ListSkeleton label="Loading meal collections…" rows={4} />
      ) : clock.isError ? (
        <Failed title="Could not load meal collections" error={clock.error} retry={() => void clock.refetch()} />
      ) : (
        <>
          <Filters clock={clock.data} date={date} mealTypeId={mealTypeId} onChange={setFilter} />
          {list.isPending ? (
            <ListSkeleton label="Loading meal collections…" rows={4} />
          ) : list.isError ? (
            <Failed title="Could not load meal collections" error={list.error} retry={() => void list.refetch()} />
          ) : list.data.items.length === 0 ? (
            <EmptyState title={`No meal collections on ${formatMenuDate(date, "short")}`} icon={<ClipboardCheckIcon className="size-6" />}>
              Collections appear here as the kitchen scans students' meal passes.
            </EmptyState>
          ) : (
            <section aria-label="Collections" className={`space-y-3 transition-opacity ${list.isPlaceholderData ? "opacity-60" : ""}`}>
              <p className="text-sm text-slate-600">
                <span className="font-semibold text-charcoal">{list.data.totals.active}</span> counted ·{" "}
                <span className="font-semibold text-charcoal">{list.data.totals.voided}</span> voided
              </p>
              <ul className="divide-y divide-line rounded-lg border border-line bg-white shadow-card">
                {list.data.items.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-sm">
                    <span className="w-12 font-mono tabular-nums text-slate-600">{formatTimeIn(c.collectedAt, list.data.timeZone)}</span>
                    <Link to={collectionPath(messId, c.id)} className={`${linkClass} min-w-0 font-medium`}>
                      {c.studentName}
                    </Link>
                    <span className="text-slate-700">{c.mealName}</span>
                    <span className="flex flex-wrap gap-1.5">{collectionBadges(c)}</span>
                    <span className="ml-auto text-xs text-slate-600">Recorded by {c.collectedByName}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Filters({
  clock,
  date,
  mealTypeId,
  onChange,
}: {
  clock: MealTypeListResponse;
  date: string;
  mealTypeId: string | undefined;
  onChange: (next: { date?: string; mealTypeId?: string | undefined }) => void;
}) {
  const dateId = useId();
  const mealId = useId();
  return (
    <div className={`${cardClass} flex flex-wrap items-end gap-4 p-4`}>
      <div>
        <label htmlFor={dateId} className={labelClass}>
          Date
        </label>
        <div className="flex items-center gap-1.5">
          <Button size="icon" variant="ghost" aria-label="Previous day" onClick={() => onChange({ date: shiftDate(date, -1) })}>
            ‹
          </Button>
          <input
            id={dateId}
            type="date"
            value={date}
            onChange={(e) => {
              if (isMenuDate(e.target.value)) onChange({ date: e.target.value });
            }}
            className={`${inputClass} w-auto`}
          />
          <Button size="icon" variant="ghost" aria-label="Next day" onClick={() => onChange({ date: shiftDate(date, 1) })}>
            ›
          </Button>
        </div>
      </div>
      <div className="min-w-48">
        <label htmlFor={mealId} className={labelClass}>
          Meal
        </label>
        <select id={mealId} value={mealTypeId ?? ""} onChange={(e) => onChange({ mealTypeId: e.target.value || undefined })} className={inputClass}>
          <option value="">All meals</option>
          {clock.items.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.archived ? " (archived)" : ""}
            </option>
          ))}
        </select>
      </div>
      {date !== clock.businessDate ? (
        <Button size="sm" variant="ghost" onClick={() => onChange({ date: clock.businessDate })}>
          Today
        </Button>
      ) : null}
    </div>
  );
}

// ── Detail and void ─────────────────────────────────────────────────────────────────────────────────────

export function MealCollectionDetailPage() {
  const { collectionId = "" } = useParams();
  return <CollectionsGate>{(messId, mayVoid) => <CollectionDetail key={collectionId} messId={messId} id={collectionId} mayVoid={mayVoid} />}</CollectionsGate>;
}

function CollectionDetail({ messId, id, mayVoid }: { messId: string; id: string; mayVoid: boolean }) {
  const detail = useMealCollection(messId, id);
  const clock = useAllMealTypes(messId);
  const toast = useToast();
  const [voiding, setVoiding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const back = (
    <nav aria-label="Meal collections" className="text-sm">
      <Link to={collectionsPath(messId, detail.data ? { date: detail.data.date } : {})} className={linkClass}>
        ← Meal collections
      </Link>
    </nav>
  );

  if (detail.isPending || clock.isPending) {
    return (
      <div className="space-y-5">
        {back}
        <ListSkeleton label="Loading the collection…" rows={3} />
      </div>
    );
  }
  if (detail.isError || clock.isError) {
    return (
      <div className="space-y-5">
        {back}
        <Failed
          title="Could not load this collection"
          error={detail.error ?? clock.error}
          retry={() => {
            if (detail.isError) void detail.refetch();
            if (clock.isError) void clock.refetch();
          }}
        />
      </div>
    );
  }

  const c = detail.data;
  const tz = clock.data.timeZone;
  return (
    <div className="space-y-5">
      {back}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold sm:text-[1.65rem]">{c.studentName}</h1>
          {collectionBadges(c)}
        </div>
        <p className="text-sm text-slate-600">
          {c.mealName} · {formatMenuDate(c.date)}
        </p>
      </div>

      {notice ? <Alert tone="info">{notice}</Alert> : null}

      <section aria-labelledby="record-heading" className={`${cardClass} p-5`}>
        <h2 id="record-heading" className="mb-3 text-base font-semibold">
          Collection record
        </h2>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Field label="Collected at">{formatInstant(c.collectedAt, tz)}</Field>
          <Field label="Recorded by">{c.collectedByName}</Field>
          <Field label="Meal">{c.mealName}</Field>
          <Field label="Menu served">
            <Link to={mealHistoryPath(messId, c.date, c.mealTypeId, c.publishedVersion)} className={linkClass}>
              Version {c.publishedVersion}
            </Link>
          </Field>
          <Field label="Collection">{c.attempt === 1 ? "First collection of this meal" : `Collected again after a void (#${c.attempt})`}</Field>
        </dl>
        <p className="mt-4 text-xs text-slate-600">A collection record is permanent. It is never edited or deleted; a mistake is corrected with a void.</p>
      </section>

      {c.void ? (
        <section aria-labelledby="void-heading" className="rounded-lg border border-red-200 bg-red-50 p-5 text-red-900">
          <h2 id="void-heading" className="mb-3 text-base font-semibold">
            Voided
          </h2>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Field label="Reason" wide>
              {c.void.reason}
            </Field>
            <Field label="Voided by">{c.void.voidedByName}</Field>
            <Field label="Voided at">{formatInstant(c.void.voidedAt, tz)}</Field>
          </dl>
          <p className="mt-4 text-xs opacity-85">This collection no longer counts as served. The record above is kept unchanged.</p>
        </section>
      ) : mayVoid ? (
        <section aria-labelledby="void-action-heading" className={`${cardClass} flex flex-wrap items-center gap-4 p-5`}>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="void-action-heading" className="text-base font-semibold">
              Recorded by mistake?
            </h2>
            <p className="text-sm text-slate-600">Void it with a reason. It stays in the history; the student can then collect this meal with a new pass.</p>
          </div>
          <Button variant="danger" onClick={() => setVoiding(true)}>
            Void collection…
          </Button>
        </section>
      ) : null}

      {voiding ? (
        <VoidCollectionDialog
          messId={messId}
          collection={c}
          onClose={() => setVoiding(false)}
          onDone={(outcome) => {
            setVoiding(false);
            if (outcome === "voided") {
              toast.show("success", "Collection voided.");
            } else {
              setNotice("This collection had already been voided, so nothing was changed. The void that was recorded is shown below.");
              void detail.refetch();
            }
          }}
        />
      ) : null}
    </div>
  );
}

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <dt className="text-xs font-medium uppercase tracking-wide opacity-70">{label}</dt>
      <dd className="mt-0.5 break-words font-medium">{children}</dd>
    </div>
  );
}
