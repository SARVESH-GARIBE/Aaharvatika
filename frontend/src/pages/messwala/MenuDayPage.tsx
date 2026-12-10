import { PERMISSIONS, type MenuDayMealView, type MenuDayResponse } from "@aaharvatika/shared";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ImageSurface } from "../../components/ui/ImageSurface";
import { glassDark, glassWhite, linkClass } from "../../components/ui/styles";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { CopyVersionDialog } from "../../features/menu-days/CopyVersionDialog";
import { describeDayError, isMealLocked, isStaleDayError } from "../../features/menu-days/day-errors";
import { asOfNow, formatMenuDate, formatTimeIn, isMenuDate, lockState, nextLockIn, phaseLabel, readOnlyReason, serverClockOffset, shiftDate, sourceLabel, versionLabel } from "../../features/menu-days/day-state";
import { useMenuDay, useMenuDayActions } from "../../features/menu-days/menu-days.queries";
import { OverrideEditorDialog } from "../../features/menu-days/OverrideEditorDialog";
import { menuDayPath, menusPath } from "../../features/menu-days/paths";
import { mealHistoryPath } from "../../features/publishing/paths";
import { summarize } from "../../features/templates/grid-state";
import { mealImage } from "../../lib/images";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";
import { useUnsavedChanges } from "../../routes/unsaved-changes";
import { templatesPath } from "./TemplatesPage";

/** setTimeout's ceiling (~24.8 days); a lock further away is picked up by a later read. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** Fire just after the lock instant, never a hair before it. */
const LOCK_MARGIN_MS = 5;

type Dialog = { kind: "edit"; meal: MenuDayMealView; locked: boolean } | { kind: "revert"; meal: MenuDayMealView } | { kind: "copy"; meal: MenuDayMealView } | null;

const badge = "rounded-full px-2 py-0.5 text-xs font-medium";
const SOURCE_TONES = { override: "bg-brand-50 text-brand-800 ring-1 ring-inset ring-brand-100", template: "bg-charcoal/5 text-charcoal ring-1 ring-inset ring-charcoal/10", none: "bg-charcoal/5 text-slate-700 ring-1 ring-inset ring-charcoal/10" } as const;

export function MenuDayPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  const { date = "" } = useParams();

  if (!can(role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be viewed or changed while a mess is suspended.
      </Alert>
    );
  }
  if (!isMenuDate(date)) return <NotFound message="That is not a valid date." />;
  return <Day key={date} messId={messId} date={date} />;
}

function Day({ messId, date }: { messId: string; date: string }) {
  const day = useMenuDay(messId, date);
  const actions = useMenuDayActions(messId, date);
  const toast = useToast();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Dialog>(null);
  /** The meal editor holds changes that are not saved: leaving this date asks first. */
  const [editorDirty, setEditorDirty] = useState(false);
  const confirmLeave = useUnsavedChanges(editorDirty);

  // Closing the tab or reloading with unsaved changes asks too.
  useEffect(() => {
    if (!editorDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editorDirty]);

  // The server's clock, read from the last response (`now` vs. when it arrived): the countdown never asks the server.
  const offset = serverClockOffset(day.data?.now, day.dataUpdatedAt);
  const serverNow = offset === null ? null : Date.now() + offset;
  // Re-render exactly when the next meal locks, so it turns read-only at zero; then read the day once from the server.
  const [, setLockTick] = useState(0);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const meals = day.data?.meals;
  useEffect(() => {
    if (!meals || offset === null) return;
    const ms = nextLockIn(meals, Date.now() + offset);
    if (ms === null || ms > MAX_TIMER_MS) return;
    const timer = window.setTimeout(() => {
      const now = Date.now() + offset;
      const open = dialogRef.current;
      if (open && lockState(open.meal, now).kind === "locked") {
        if (open.kind === "edit") setDialog({ ...open, locked: true });
        else {
          setDialog(null);
          toast.show("error", `${open.meal.name} is now locked: its menu can no longer be changed.`);
        }
      }
      setLockTick((n) => n + 1);
      void day.refetch();
    }, ms + LOCK_MARGIN_MS);
    return () => window.clearTimeout(timer);
    // `day.refetch` and `toast` are stable; the timer follows the data and the clock offset.
  }, [meals, offset]);

  /** In-page links that leave this date (calendar, previous / next day) ask while the editor is unsaved. */
  const guard = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!editorDirty || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    confirmLeave(() => void navigate(to));
  };

  if (day.isPending) return <ListSkeleton label="Loading the day's menus…" rows={3} />;
  if (day.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load this day">
          {describeDayError(day.error).message}
        </Alert>
        <Button onClick={() => void day.refetch()}>Try again</Button>
      </div>
    );
  }
  const view = { ...day.data, meals: day.data.meals.map((m) => asOfNow(m, serverNow)) };
  const pendingCount = view.meals.filter((m) => m.pendingChanges).length;

  const close = () => {
    setDialog(null);
    actions.set.reset();
    actions.clear.reset();
    actions.copy.reset();
  };
  /** After a refusal that means the screen is out of date, read the day again (cards turn read-only). */
  const onFailure = (error: unknown) => {
    if (isStaleDayError(error)) void day.refetch();
  };

  function markNotServed(meal: MenuDayMealView) {
    actions.set.mutate(
      { mealTypeId: meal.mealTypeId, body: { kind: "NOT_SERVED" } },
      {
        onSuccess: () => toast.show("success", `${meal.name} is marked as not served on this day.`),
        onError: (error) => {
          toast.show("error", describeDayError(error).message);
          onFailure(error);
        },
      },
    );
  }

  return (
    <div className="space-y-5">
      <nav aria-label="Dates" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <Link to={menusPath(messId, date)} onClick={guard(menusPath(messId, date))} className="font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline">
          ← Menu calendar
        </Link>
        <span className="ml-auto flex gap-3">
          <Link to={menuDayPath(messId, shiftDate(date, -1))} onClick={guard(menuDayPath(messId, shiftDate(date, -1)))} className="font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline">
            Previous day
          </Link>
          <Link to={menuDayPath(messId, shiftDate(date, 1))} onClick={guard(menuDayPath(messId, shiftDate(date, 1)))} className="font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline">
            Next day
          </Link>
        </span>
      </nav>

      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold sm:text-[1.65rem]">{formatMenuDate(date)}</h1>
          {date === view.businessDate ? <span className={`${badge} bg-charcoal text-white`}>Today</span> : null}
        </div>
        <TemplateLine view={view} messId={messId} />
      </header>

      {pendingCount > 0 ? (
        <Alert tone="info" title="Not published yet">
          {pendingCount === 1 ? "1 meal has" : `${pendingCount} meals have`} a menu that differs from what is published (or was never published).
        </Alert>
      ) : null}

      {view.meals.length === 0 ? (
        <Alert tone="info" title="No meal types">
          This mess has no active meal types, so there is nothing to plan.
        </Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {view.meals.map((meal) => (
            <MealCard
              key={meal.mealTypeId}
              messId={messId}
              meal={meal}
              view={view}
              offset={offset}
              busy={
                (actions.set.isPending && actions.set.variables?.mealTypeId === meal.mealTypeId) ||
                (actions.clear.isPending && actions.clear.variables === meal.mealTypeId) ||
                (actions.copy.isPending && actions.copy.variables?.mealTypeId === meal.mealTypeId)
              }
              onEdit={() => setDialog({ kind: "edit", meal, locked: false })}
              onNotServed={() => markNotServed(meal)}
              onRevert={() => setDialog({ kind: "revert", meal })}
              onCopy={() => setDialog({ kind: "copy", meal })}
            />
          ))}
        </div>
      )}

      {view.archivedOverrides.length > 0 ? (
        <section aria-labelledby="archived-overrides-heading" className="rounded-lg border border-line bg-canvas p-4">
          <h2 id="archived-overrides-heading" className="text-base font-semibold">
            Changes kept for archived meal types
          </h2>
          <p className="mt-1 text-sm text-slate-600">These are kept but not used and cannot be changed. Restore the meal type to use them again.</p>
          <ul className="mt-2 space-y-1 text-sm">
            {view.archivedOverrides.map((o) => (
              <li key={o.mealTypeId}>
                <span className="font-medium">{o.mealTypeName}:</span> {o.kind === "NOT_SERVED" ? "not served" : "changed menu"}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-xs text-slate-600">Changes on this page apply to this date only. They never change a template or a menu that is already published.</p>

      {dialog?.kind === "edit" ? (
        <OverrideEditorDialog
          title={`${dialog.meal.name} · ${formatMenuDate(date, "short")}`}
          start={dialog.meal.resolved ?? dialog.meal.templateMeal}
          pending={actions.set.isPending}
          error={actions.set.error ? describeDayError(actions.set.error) : null}
          locked={dialog.locked}
          onDirtyChange={setEditorDirty}
          onClose={close}
          onSave={(body) =>
            actions.set.mutate(
              { mealTypeId: dialog.meal.mealTypeId, body },
              {
                onSuccess: () => {
                  close();
                  toast.show("success", `${dialog.meal.name} for this day was saved.`);
                },
                onError: (error) => {
                  // The meal locked meanwhile: keep the text on screen, read-only.
                  if (isMealLocked(error)) setDialog({ ...dialog, locked: true });
                  onFailure(error);
                },
              },
            )
          }
        />
      ) : null}

      {dialog?.kind === "revert" ? (
        <ConfirmDialog
          title={`Revert ${dialog.meal.name} to the template?`}
          confirmLabel="Revert"
          pending={actions.clear.isPending}
          error={actions.clear.error}
          describe={describeDayError}
          onCancel={close}
          onConfirm={() =>
            actions.clear.mutate(dialog.meal.mealTypeId, {
              onSuccess: () => {
                close();
                toast.show("success", `${dialog.meal.name} now follows the template again.`);
              },
              onError: onFailure,
            })
          }
        >
          <p>This day's change to {dialog.meal.name} is removed.</p>
          <p>
            {dialog.meal.templateMeal
              ? `The template serves: ${summarize(dialog.meal.templateMeal.items.map((i) => i.name))}.`
              : "The template plans nothing for this meal, so nothing will be served."}
          </p>
        </ConfirmDialog>
      ) : null}

      {dialog?.kind === "copy" && dialog.meal.current ? (
        <CopyVersionDialog
          mealName={dialog.meal.name}
          current={dialog.meal.current}
          replacesOverride={dialog.meal.override !== null}
          pending={actions.copy.isPending}
          error={actions.copy.error ? describeDayError(actions.copy.error) : null}
          onClose={close}
          onCopy={(version) =>
            actions.copy.mutate(
              { mealTypeId: dialog.meal.mealTypeId, version },
              {
                onSuccess: () => {
                  close();
                  toast.show("success", `Version ${version} is now ${dialog.meal.name} for this day.`);
                },
                onError: onFailure,
              },
            )
          }
        />
      ) : null}
    </div>
  );
}

function TemplateLine({ view, messId }: { view: MenuDayResponse; messId: string }) {
  if (view.template) {
    return (
      <p className="text-sm text-slate-600">
        Default template: <span className="font-medium">{view.template.name}</span> (version {view.template.revision})
      </p>
    );
  }
  return (
    <p className="text-sm text-slate-600">
      No default template is set, so meals have only the changes made for this day.{" "}
      <Link to={templatesPath(messId)} className="font-medium text-brand-700 underline underline-offset-4 transition-colors hover:text-brand-800">
        Choose a default template
      </Link>
    </p>
  );
}

interface CardProps {
  messId: string;
  meal: MenuDayMealView;
  view: MenuDayResponse;
  /** Server clock minus browser clock, or null when unknown. */
  offset: number | null;
  busy: boolean;
  onEdit: () => void;
  onNotServed: () => void;
  onRevert: () => void;
  onCopy: () => void;
}

function MealCard({ messId, meal, view, offset, busy, onEdit, onNotServed, onRevert, onCopy }: CardProps) {
  const headingId = `meal-${meal.mealTypeId}`;
  const source = sourceLabel(meal);
  const reason = readOnlyReason(meal, view.date, view.businessDate, view.timeZone);
  const notServed = meal.override?.kind === "NOT_SERVED";

  return (
    // Full-bleed photo card: the food fills the card; name, status, menu and actions float on frosted panels.
    <ImageSurface
      as="article"
      aria-labelledby={headingId}
      src={mealImage(meal.key)}
      hoverZoom
      imgFilter={reason ? "grayscale-[55%]" : ""}
      className="flex min-h-[25rem] flex-col gap-3 p-3 sm:min-h-[27rem]"
    >
      <div className={`${glassDark} flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 py-3`}>
        <h2 id={headingId} className="text-lg font-semibold text-white">
          {meal.name}
        </h2>
        <LockLine meal={meal} view={view} offset={offset} />
      </div>

      {/* Compact white glass: the food stays the dominant visual above it. */}
      <div className={`${glassWhite} mt-auto space-y-2 px-3.5 py-3`}>
        <div className="flex flex-wrap items-center gap-1">
          <span className={`${badge} ${SOURCE_TONES[source.tone]}`}>{source.text}</span>
          <span className={`${badge} bg-charcoal/5 text-charcoal ring-1 ring-inset ring-charcoal/10`}>{versionLabel(meal.current)}</span>
          {meal.pendingChanges ? <span className={`${badge} bg-warning-100 text-warning-900`}>Not published yet</span> : null}
        </div>

        {meal.resolved ? (
          <div className="text-sm leading-snug">
            <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
              {meal.resolved.items.map((item, index) => (
                <li key={index} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-brand-500" />
                  <span>
                    <span className="font-semibold text-charcoal">{item.name}</span>
                    {item.description ? <span className="text-slate-700">{` — ${item.description}`}</span> : ""}
                    {item.note ? <span className="text-slate-600"> ({item.note})</span> : null}
                  </span>
                </li>
              ))}
            </ul>
            {meal.resolved.note ? <p className="mt-1 text-slate-700">{meal.resolved.note}</p> : null}
          </div>
        ) : (
          <p className="text-sm text-slate-700">{notServed ? "Not served on this day." : "Nothing is planned for this meal."}</p>
        )}

        {meal.override && meal.templateMeal ? (
          <p className="text-xs text-slate-600">Template: {summarize(meal.templateMeal.items.map((i) => i.name))}</p>
        ) : null}
        {!meal.service ? (
          <p className="rounded-md bg-warning-50/90 px-2.5 py-1.5 text-xs text-warning-900 ring-1 ring-inset ring-warning-200">This meal type has no service time yet. You can plan it, but it cannot be published until service times are set.</p>
        ) : null}

        {reason ? (
          <p className="rounded-md bg-charcoal/5 px-3 py-2 text-sm text-charcoal">{reason}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          {reason ? null : (
            <>
              <Button variant="primary" size="xs" aria-label={`Edit menu for ${meal.name}`} disabled={busy} onClick={onEdit}>
                Edit menu
              </Button>
              {!notServed ? (
                <Button size="xs" aria-label={`Mark ${meal.name} as not served`} loading={busy} onClick={onNotServed}>
                  Not served
                </Button>
              ) : null}
              {meal.override ? (
                <Button size="xs" aria-label={`Revert to template for ${meal.name}`} disabled={busy} onClick={onRevert}>
                  Revert to template
                </Button>
              ) : null}
              {meal.current ? (
                <Button size="xs" aria-label={`Use a published version for ${meal.name}`} disabled={busy} onClick={onCopy}>
                  Use a published version
                </Button>
              ) : null}
            </>
          )}
          {meal.current ? (
            <Link to={mealHistoryPath(messId, view.date, meal.mealTypeId)} aria-label={`Version history of ${meal.name}`} className={`ml-auto px-1 text-[0.8125rem] ${linkClass}`}>
              Version history
            </Link>
          ) : null}
        </div>
      </div>
    </ImageSurface>
  );
}

/**
 * The meal's place in time. In the last hours before the lock it counts down ("Edits close in 12 minutes"),
 * ticking locally from the server's clock reading; otherwise it states the lock or phase.
 */
function LockLine({ meal, view, offset }: { meal: MenuDayMealView; view: MenuDayResponse; offset: number | null }) {
  const [, tick] = useState(0);
  const current = lockState(meal, offset === null ? null : Date.now() + offset);
  const counting = current.kind === "counting";
  useEffect(() => {
    if (!counting) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [counting]);
  if (current.kind === "counting") {
    return (
      <p role="timer" aria-label={`${meal.name}: ${current.text}`} className="text-sm font-semibold text-white">
        {current.text}
        <span className="font-normal text-white/75"> · at {formatTimeIn(meal.service!.locksAt, view.timeZone)}</span>
      </p>
    );
  }
  return <p className="text-sm font-medium text-white/85">{phaseLabel(meal, view.date, view.timeZone)}</p>;
}
