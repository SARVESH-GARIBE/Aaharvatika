import { PERMISSIONS, type MenuDayMealView, type PreviewResponse, type PublishedDayView, type PublishResponse, type TemplateSummaryResponse } from "@aaharvatika/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button, CancelButton } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { LinkIcon, SendIcon } from "../../components/ui/icons";
import { Modal } from "../../components/ui/Modal";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { describeDayError } from "../../features/menu-days/day-errors";
import { formatMenuDate, formatTimeIn, isMenuDate, shiftDate } from "../../features/menu-days/day-state";
import { DAY_STATE_TEXT, dayState, mealState, shareText, whatsAppShareUrl, type DayState } from "../../features/menu-days/menu-status";
import { setOverride } from "../../features/menu-days/menu-days.api";
import { menuDayKeys, useMenuCalendar, useMenuDay, useMenuDayActions } from "../../features/menu-days/menu-days.queries";
import { OverrideEditorDialog } from "../../features/menu-days/OverrideEditorDialog";
import { menuDayPath } from "../../features/menu-days/paths";
import { studentMenuUrl } from "../../features/menu-share/menu-share.api";
import { useMenuShare, useMenuShareActions } from "../../features/menu-share/menu-share.queries";
import { describePublishError, isPreviewStale } from "../../features/publishing/publish-errors";
import { closureText } from "../../features/publishing/PreviewView";
import { usePublishedMenus, usePublishingActions } from "../../features/publishing/publishing.queries";
import { getTemplate } from "../../features/templates/templates.api";
import { useActiveMealTypes, useTemplateActions, useTemplates } from "../../features/templates/templates.queries";
import { useMess } from "../../routes/mess-context";
import { templatesPath } from "./TemplatesPage";

const CARD = "rounded-2xl border border-[#efe6da] bg-white p-4 sm:p-5";
const IVORY = "bg-[#FAF4E6]";
const STATE_TONE: Record<DayState, BadgeTone> = { EMPTY: "neutral", DRAFT: "warning", PUBLISHED: "success", UPDATED: "info" };

/**
 * The Menu section's front door: one day at a time (today first) with its weekly strip. Add the dishes, preview, publish,
 * then share. It uses the same menu days, publishing and share-link features as every other menu screen; nothing here is a
 * second menu system, and nothing is published or sent without an explicit confirmation.
 */
export function MenuTodayPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (membership.messStatus === "SUSPENDED") return <Alert tone="warning" title="This mess is suspended">Menus cannot be viewed or changed while a mess is suspended.</Alert>;
  return <Menu messId={membership.messId} messName={membership.messName} active={membership.messStatus === "ACTIVE"} />;
}

const weekStartOf = (date: string) => shiftDate(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
const isoWeekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

function Menu({ messId, messName, active }: { messId: string; messName: string; active: boolean }) {
  const [params, setParams] = useSearchParams();
  const clock = useActiveMealTypes(messId); // today in the MESS's time zone, never the browser's
  const asked = params.get("date") ?? params.get("from");
  const date = asked && isMenuDate(asked) ? asked : clock.data?.businessDate ?? null;
  if (clock.isError) return <Alert tone="error" title="Could not load the menu">{describeDayError(clock.error).message}</Alert>;
  if (!date || !clock.data) return <ListSkeleton label="Loading the menu…" rows={3} />;
  const go = (next: string) => setParams(next === clock.data.businessDate ? {} : { date: next }, { replace: true });
  return <Day key={date} messId={messId} messName={messName} active={active} date={date} businessDate={clock.data.businessDate} timeZone={clock.data.timeZone} go={go} />;
}

function Day({ messId, messName, active, date, businessDate, timeZone, go }: { messId: string; messName: string; active: boolean; date: string; businessDate: string; timeZone: string; go: (d: string) => void }) {
  const day = useMenuDay(messId, date);
  const actions = useMenuDayActions(messId, date);
  const toast = useToast();
  const weekStart = weekStartOf(date);
  const week = useMenuCalendar(messId, { from: weekStart, to: shiftDate(weekStart, 6) });
  const published = usePublishedMenus(messId, { from: weekStart, to: shiftDate(weekStart, 6) });
  const [editing, setEditing] = useState<MenuDayMealView | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [justPublished, setJustPublished] = useState(false);
  const isToday = date === businessDate;
  const noun = isToday ? "today's menu" : "this day's menu";

  if (day.isPending) return <ListSkeleton label="Loading the day's menu…" rows={3} />;
  if (day.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load this day">{describeDayError(day.error).message}</Alert>
        <Button onClick={() => void day.refetch()}>Try again</Button>
      </div>
    );
  }
  const view = day.data;
  const state = dayState(view.meals.map((m) => ({ served: m.resolved !== null, current: m.current, pendingChanges: m.pendingChanges })));
  const publishedDay: PublishedDayView | undefined = published.data?.days.find((d) => d.date === date);
  const closure = publishedDay?.closure ?? null;
  const editable = view.meals.filter((m) => m.resolved !== null).length;
  const pastDay = date < businessDate;

  return (
    <div className="space-y-5">
      <header className={`${IVORY} rounded-2xl border border-[#efe6da] p-4 sm:p-5`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="font-display text-2xl font-semibold text-charcoal sm:text-3xl">{isToday ? "Today's menu" : "Menu"}</h1>
          <Badge tone={STATE_TONE[state]}>{DAY_STATE_TEXT[state]}</Badge>
        </div>
        <p className="mt-1 text-base text-slate-700">{formatMenuDate(date)}{isToday ? "" : date === shiftDate(businessDate, 1) ? " · Tomorrow" : ""}</p>
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <Button size="sm" onClick={() => go(shiftDate(date, -1))} aria-label="Previous day">← Previous day</Button>
          {!isToday ? <Button size="sm" onClick={() => go(businessDate)}>Today</Button> : null}
          <Button size="sm" onClick={() => go(shiftDate(date, 1))} aria-label="Next day">Next day →</Button>
          <label className="block text-sm font-medium text-charcoal">Go to date<DateInput aria-label="Go to date" value={date} onChange={(e) => isMenuDate(e.target.value) && go(e.target.value)} className="mt-1 block w-44" /></label>
        </div>
      </header>

      <WeekStrip weekStart={weekStart} selected={date} businessDate={businessDate} onPick={go} calendar={week.data} published={published.data?.days} />

      {closure ? (
        <Alert tone="warning" title="The mess is closed">
          <p>{closureText(closure)}</p>
          <p className="mt-1">Students see this instead of the menu{closure.wholeDay ? "" : " for the closed meals"}. <Link to={`/m/${encodeURIComponent(messId)}/closures`} className={linkClass}>Change holidays and closures</Link></p>
        </Alert>
      ) : null}
      {!active ? <Alert tone="info" title="This mess is not active yet">You can plan menus now. Publishing starts once the mess is active.</Alert> : null}

      {view.meals.length === 0 ? (
        <Alert tone="info" title="No meals set up">This mess has no active meal types, so there is nothing to plan.</Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {view.meals.map((meal) => (
            <MealSection key={meal.mealTypeId} meal={meal} timeZone={timeZone} onEdit={() => setEditing(meal)} readOnlyDay={pastDay} />
          ))}
        </div>
      )}

      <section aria-label="Publish" className={`${CARD} flex flex-wrap items-center gap-3`}>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-charcoal">{state === "PUBLISHED" ? "Students can see this menu." : state === "UPDATED" ? "You changed the menu after publishing." : state === "DRAFT" ? "Students cannot see this menu yet." : "Add dishes to a meal to get started."}</p>
          <p className="text-sm text-slate-600">You will see exactly what goes out before anything is published.</p>
        </div>
        <Button variant="primary" disabled={!active || pastDay || editable === 0} onClick={() => setPublishing(true)}>
          {state === "UPDATED" ? `Publish the update` : `Publish ${noun}`}
        </Button>
      </section>

      {publishedDay && publishedDay.meals.length > 0 ? (
        <ShareCard messId={messId} messName={messName} day={publishedDay} businessDate={businessDate} timeZone={timeZone} unpublishedChanges={state === "UPDATED"} justPublished={justPublished} />
      ) : null}

      <SavedMenus messId={messId} date={date} weekStart={weekStart} businessDate={businessDate} />

      <nav aria-label="More menu tools" className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <Link to={`/m/${encodeURIComponent(messId)}/menus/calendar`} className={linkClass}>Month calendar</Link>
        <Link to={menuDayPath(messId, date)} className={linkClass}>Advanced options for this day</Link>
        <Link to={`/m/${encodeURIComponent(messId)}/menus/publications`} className={linkClass}>Publishing history</Link>
        <Link to={`/m/${encodeURIComponent(messId)}/menu`} className={linkClass}>Everything students can see</Link>
      </nav>

      {editing ? (
        <OverrideEditorDialog
          title={`${editing.name} · ${formatMenuDate(date, "short")}`}
          start={editing.resolved ?? editing.templateMeal}
          pending={actions.set.isPending}
          error={actions.set.error ? describeDayError(actions.set.error) : null}
          locked={!editing.editable}
          onClose={() => (setEditing(null), actions.set.reset())}
          onSave={(body) =>
            actions.set.mutate(
              { mealTypeId: editing.mealTypeId, body },
              { onSuccess: () => (setEditing(null), toast.show("success", `${editing.name} saved as a draft. Publish to show it to students.`)), onError: () => void day.refetch() },
            )
          }
        />
      ) : null}

      {publishing ? (
        <PublishDialog
          messId={messId}
          date={date}
          templateId={view.template?.id ?? null}
          templateName={view.template?.name ?? null}
          onClose={() => setPublishing(false)}
          onPublished={(r) => {
            setPublishing(false);
            setJustPublished(r.created.length > 0);
            toast.show("success", r.created.length > 0 ? "Published. Now share it with students." : "Nothing needed publishing.");
          }}
        />
      ) : null}
    </div>
  );
}

function WeekStrip({ weekStart, selected, businessDate, onPick, calendar, published }: { weekStart: string; selected: string; businessDate: string; onPick: (d: string) => void; calendar: ReturnType<typeof useMenuCalendar>["data"]; published: PublishedDayView[] | undefined }) {
  return (
    <nav aria-label="This week" className="grid grid-cols-7 gap-1.5 sm:gap-2">
      {Array.from({ length: 7 }, (_, i) => shiftDate(weekStart, i)).map((d) => {
        const meals = calendar?.days.find((x) => x.date === d)?.meals;
        const state = meals ? dayState(meals) : null;
        const closed = published?.find((x) => x.date === d)?.closure?.wholeDay ?? false;
        const name = new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short" });
        const on = d === selected;
        return (
          <button
            key={d}
            type="button"
            onClick={() => onPick(d)}
            aria-current={on ? "date" : undefined}
            aria-label={`${formatMenuDate(d)}${d === businessDate ? ", today" : ""}${closed ? ", closed" : state ? `, ${DAY_STATE_TEXT[state]}` : ""}`}
            className={`flex min-h-16 flex-col items-center justify-center rounded-xl border px-1 py-2 text-center transition-colors ${on ? "border-brand-600 bg-brand-600 text-white" : "border-[#efe6da] bg-white hover:bg-[#FAF4E6]"}`}
          >
            <span className="text-xs font-medium">{name}</span>
            <span className="text-base font-semibold">{Number(d.slice(8))}</span>
            <span aria-hidden="true" className={`mt-0.5 size-2 rounded-full ${closed ? "bg-slate-400" : state === "PUBLISHED" ? "bg-emerald-500" : state === "UPDATED" ? "bg-sky-500" : state === "DRAFT" ? "bg-amber-400" : on ? "bg-white/40" : "bg-slate-200"}`} />
          </button>
        );
      })}
    </nav>
  );
}

function MealSection({ meal, timeZone, onEdit, readOnlyDay }: { meal: MenuDayMealView; timeZone: string; onEdit: () => void; readOnlyDay: boolean }) {
  const items = meal.resolved?.items ?? [];
  const notServed = meal.override?.kind === "NOT_SERVED";
  const state = mealState({ served: meal.resolved !== null, current: meal.current, pendingChanges: meal.pendingChanges });
  const locked = !readOnlyDay && !meal.editable;
  return (
    <section aria-label={meal.name} className={`${CARD} flex flex-col gap-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-charcoal">{meal.name}</h2>
          {meal.service ? <p className="text-sm text-slate-600">{formatTimeIn(meal.service.startsAt, timeZone)}–{formatTimeIn(meal.service.endsAt, timeZone)}</p> : null}
        </div>
        <Badge tone={notServed ? "neutral" : STATE_TONE[state]}>{notServed ? "Not served" : state === "EMPTY" ? "Empty" : state === "DRAFT" ? "Draft" : state === "UPDATED" ? "Updated" : "Published"}</Badge>
      </div>
      {items.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {items.map((item, i) => (
            <li key={`${item.name}-${i}`} className="flex gap-2"><span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-brand-500" /><span><span className="font-medium text-charcoal">{item.name}</span>{item.description ? <span className="text-slate-600"> — {item.description}</span> : null}</span></li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-600">{notServed ? "This meal is marked as not served today." : "No dishes added yet."}</p>
      )}
      <div className="mt-auto flex items-center gap-3">
        <Button size="sm" onClick={onEdit} disabled={readOnlyDay || locked} aria-label={`${items.length > 0 ? "Edit" : "Add dishes to"} ${meal.name}`}>{items.length > 0 ? "Edit" : "Add dishes"}</Button>
        {locked ? <span className="text-xs text-slate-600">Final — it can no longer be changed.</span> : null}
        {readOnlyDay ? <span className="text-xs text-slate-600">Past days cannot be changed.</span> : null}
      </div>
    </section>
  );
}

const STATUS_TEXT: Record<string, { text: string; tone: BadgeTone }> = {
  NEW: { text: "New", tone: "success" },
  CHANGED: { text: "Updated", tone: "info" },
  UNCHANGED: { text: "Already published", tone: "neutral" },
  EMPTY: { text: "Nothing to publish", tone: "neutral" },
  CLOSED: { text: "Closed — skipped", tone: "warning" },
  LOCKED: { text: "Final — skipped", tone: "warning" },
  NO_WINDOW: { text: "No service times — skipped", tone: "warning" },
};

/** Preview first, then an explicit confirmation. Publishing sends exactly the preview (its digest), never a later edit. */
function PublishDialog({ messId, date, templateId, templateName, onClose, onPublished }: { messId: string; date: string; templateId: string | null; templateName: string | null; onClose: () => void; onPublished: (r: PublishResponse) => void }) {
  const actions = usePublishingActions(messId);
  const request = { from: date, to: date, templateId, closedDays: "skip" as const };
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const started = useRef(false);
  const load = (again: boolean) => actions.preview.mutate(request, { onSuccess: (r) => (setPreview(r), setRefreshed(again)) });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const day = preview?.days[0];
  const toPublish = (preview?.totals.new ?? 0) + (preview?.totals.changed ?? 0);
  const publish = () => {
    if (!preview) return;
    actions.publish.mutate(
      { ...request, digest: preview.digest, changeNote: null },
      {
        onSuccess: onPublished,
        onError: (error) => {
          if (!isPreviewStale(error)) return;
          setConfirming(false); // something changed meanwhile: nothing was written; show the fresh preview
          actions.publish.reset();
          load(true);
        },
      },
    );
  };

  return (
    <Modal title={confirming ? "Publish this menu?" : "Preview before publishing"} onClose={onClose} busy={actions.publish.isPending}>
      <div className="space-y-4 text-sm">
        {actions.preview.isPending && !preview ? <p>Preparing the preview…</p> : null}
        {actions.preview.isError ? <Alert tone="error" title="Could not prepare the preview">{describePublishError(actions.preview.error).message}</Alert> : null}
        {refreshed ? <Alert tone="info" title="The menu changed">Something changed while you were looking. Check the preview again.</Alert> : null}
        {day ? (
          <>
            <p className="font-semibold text-charcoal">{formatMenuDate(date)}</p>
            {day.closure ? <Alert tone="warning" title="Closure">{closureText(day.closure)}</Alert> : null}
            <ul className="space-y-3">
              {day.meals.map((m) => {
                const s = STATUS_TEXT[m.status] ?? { text: m.status, tone: "neutral" as const };
                return (
                  <li key={m.mealTypeId} className="rounded-xl border border-[#efe6da] p-3">
                    <div className="flex items-center justify-between gap-2"><span className="font-semibold text-charcoal">{m.name}</span><Badge tone={s.tone}>{s.text}</Badge></div>
                    <p className="mt-1 text-slate-700">{m.items.length > 0 ? m.items.map((i) => i.name).join(", ") : "No dishes"}</p>
                  </li>
                );
              })}
            </ul>
            {templateName ? <p className="text-slate-600">Meals you did not change today use the saved weekly menu “{templateName}”.</p> : null}
            {toPublish === 0 ? <Alert tone="info" title="Nothing new to publish">Everything here is already published, or cannot be published now.</Alert> : null}
          </>
        ) : null}
        {confirming ? <Alert tone="warning" title="Students will see this straight away">{toPublish === 1 ? "1 meal" : `${toPublish} meals`} will be published. You can update it later.</Alert> : null}
        {actions.publish.isError && !isPreviewStale(actions.publish.error) ? <Alert tone="error" title="Not published">{describePublishError(actions.publish.error).message}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <CancelButton onClick={confirming ? () => setConfirming(false) : onClose} disabled={actions.publish.isPending} label={confirming ? "Go back" : "Cancel"} />
          {confirming ? (
            <Button variant="primary" onClick={publish} disabled={actions.publish.isPending}>{actions.publish.isPending ? "Publishing…" : "Yes, publish"}</Button>
          ) : (
            <Button variant="primary" disabled={!preview || toPublish === 0 || actions.preview.isPending} onClick={() => setConfirming(true)}>Publish…</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/**
 * Sharing is never claimed unless it happened: WhatsApp is only OPENED with the text (the messwala presses Send there),
 * and "copied" is shown only after the browser confirms the copy.
 */
function ShareCard({ messId, messName, day, businessDate, timeZone, unpublishedChanges, justPublished }: { messId: string; messName: string; day: PublishedDayView; businessDate: string; timeZone: string; unpublishedChanges: boolean; justPublished: boolean }) {
  const toast = useToast();
  const share = useMenuShare(messId);
  const shareActions = useMenuShareActions(messId);
  const text = shareText(messName, day, businessDate, timeZone);
  const link = share.data?.enabled && share.data.token ? studentMenuUrl(share.data.token) : null;
  const copy = (what: string, value: string) =>
    navigator.clipboard.writeText(value).then(
      () => toast.show("success", `${what} copied.`),
      () => toast.show("error", `Could not copy ${what.toLowerCase()}. Select it and copy by hand.`),
    );
  const label = day.date === businessDate ? "today's menu" : "this menu";
  return (
    <section aria-label="Share" className={`rounded-2xl border-2 p-4 sm:p-5 ${justPublished ? "border-brand-600 bg-brand-50" : `border-[#efe6da] ${IVORY}`}`}>
      <h2 className="font-display text-xl font-semibold text-charcoal">Share {label} with students</h2>
      <p className="mt-1 text-sm text-slate-700">Students can already see the published menu in the app and on the website, and by sending MENU to your WhatsApp number.</p>
      {unpublishedChanges ? <Alert tone="warning" className="mt-3" title="Changes not published">The message below has the published menu, without your latest changes.</Alert> : null}
      <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl bg-white p-3 text-sm text-charcoal" aria-label="Message preview">{text}</pre>
      <div className="mt-3 flex flex-wrap gap-2">
        <a href={whatsAppShareUrl(text)} target="_blank" rel="noopener noreferrer" className={`${buttonClass("primary")} gap-2`}><SendIcon className="size-4" />Share on WhatsApp</a>
        <Button onClick={() => void copy("Menu text", text)}>Copy menu text</Button>
        {link ? <Button onClick={() => void copy("Menu link", link)}><LinkIcon className="mr-1.5 inline size-4" />Copy menu link</Button> : null}
        {!link && share.isSuccess ? <Button onClick={() => shareActions.rotate.mutate()} disabled={shareActions.rotate.isPending}>Create a student menu link</Button> : null}
      </div>
      <p className="mt-2 text-xs text-slate-600">WhatsApp opens with the message written. Choose a group or contact and press Send there; nothing is sent from here.{link ? " Anyone with the menu link can read published menus." : ""}</p>
    </section>
  );
}

/** Saved weekly menus: apply one to this day or week as DRAFTS (publishing is still its own confirmed step), or save this week as one. */
function SavedMenus({ messId, date, weekStart, businessDate }: { messId: string; date: string; weekStart: string; businessDate: string }) {
  const templates = useTemplates(messId, false);
  const mealTypes = useActiveMealTypes(messId);
  const templateActions = useTemplateActions(messId);
  const client = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState<{ template: TemplateSummaryResponse; scope: "day" | "week" } | null>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const list = templates.data?.items.filter((t) => !t.archived) ?? [];

  async function apply(template: TemplateSummaryResponse, scope: "day" | "week") {
    setBusy(true);
    try {
      const full = await getTemplate(messId, template.id);
      const dates = (scope === "day" ? [date] : Array.from({ length: 7 }, (_, i) => shiftDate(weekStart, i))).filter((d) => d >= businessDate);
      const jobs = dates.flatMap((d) =>
        full.meals
          .filter((m) => m.weekday === isoWeekday(d) && !m.mealTypeArchived && m.items.length > 0)
          .map((m) => setOverride(messId, d, m.mealTypeId, { kind: "CONTENT", note: m.note, items: m.items })),
      );
      const results = await Promise.allSettled(jobs);
      const failed = results.filter((r) => r.status === "rejected").length;
      void client.invalidateQueries({ queryKey: menuDayKeys.all(messId) });
      toast.show(failed > 0 ? "error" : "success", failed > 0 ? `${jobs.length - failed} meals were filled; ${failed} could not be (they may be final). Nothing is published yet.` : `“${template.name}” was added as drafts. Nothing is published yet.`);
    } catch {
      toast.show("error", "Could not use that saved menu. Try again.");
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  async function saveWeek() {
    setBusy(true);
    try {
      const meals = [];
      for (let i = 0; i < 7; i += 1) {
        const d = shiftDate(weekStart, i);
        const view = await client.fetchQuery({ queryKey: menuDayKeys.day(messId, d), queryFn: () => import("../../features/menu-days/menu-days.api").then((m) => m.getDay(messId, d)), staleTime: 0 });
        for (const m of view.meals) if (m.resolved && m.resolved.items.length > 0) meals.push({ weekday: i + 1, mealTypeId: m.mealTypeId, note: m.resolved.note, items: m.resolved.items });
      }
      const created = await templateActions.create.mutateAsync({ name: name.trim(), description: null });
      await templateActions.save.mutateAsync({ templateId: created.id, body: { expectedRevision: created.revision, name: created.name, description: null, meals } });
      toast.show("success", `Saved as “${name.trim()}”. It is not published or used anywhere until you choose it.`);
      setSaving(false);
      setName("");
    } catch {
      toast.show("error", "Could not save this week. A saved menu with that name may already exist.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Saved menus" className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-charcoal">Saved weekly menus</h2>
        <Link to={templatesPath(messId)} className={linkClass}>Manage saved menus</Link>
      </div>
      <p className="text-sm text-slate-600">Reuse a weekly pattern. Using one only fills drafts; you still preview and publish.</p>
      {templates.isPending ? <p className="mt-2 text-sm">Loading…</p> : list.length === 0 ? <p className="mt-2 text-sm text-slate-700">No saved menus yet. Plan a week, then save it below.</p> : (
        <ul className="mt-3 divide-y divide-[#efe6da]">
          {list.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="font-medium text-charcoal">{t.name}{t.isDefault ? <Badge className="ml-2" tone="brand">Default</Badge> : null}</span>
              <span className="flex gap-2">
                <Button size="sm" onClick={() => setAsking({ template: t, scope: "day" })} disabled={date < businessDate}>Use for this day</Button>
                <Button size="sm" onClick={() => setAsking({ template: t, scope: "week" })}>Use for this week</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3">
        <Button size="sm" onClick={() => setSaving(true)} disabled={mealTypes.isPending}>Save this week as a saved menu</Button>
      </div>

      {asking ? (
        <Modal title={`Use “${asking.template.name}”?`} onClose={() => setAsking(null)} busy={busy}>
          <div className="space-y-3 text-sm">
            <p>This fills {asking.scope === "day" ? formatMenuDate(date) : "this week (from today onward)"} with the saved menu’s dishes, replacing any dishes you typed for those meals.</p>
            <p className="font-medium">Nothing is published. Students see no change until you publish.</p>
            <div className="flex justify-end gap-2"><CancelButton onClick={() => setAsking(null)} disabled={busy} /><Button variant="primary" disabled={busy} onClick={() => void apply(asking.template, asking.scope)}>{busy ? "Working…" : "Fill as drafts"}</Button></div>
          </div>
        </Modal>
      ) : null}
      {saving ? (
        <Modal title="Save this week" onClose={() => setSaving(false)} busy={busy}>
          <div className="space-y-3 text-sm">
            <label className="block font-medium">Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="mt-1 w-full rounded-lg border border-line px-3 py-2" placeholder="Winter week" /></label>
            <p>Saves the dishes planned for Monday to Sunday of this week. It is not published or used anywhere until you choose it.</p>
            <div className="flex justify-end gap-2"><CancelButton onClick={() => setSaving(false)} disabled={busy} /><Button variant="primary" disabled={busy || name.trim() === ""} onClick={() => void saveWeek()}>{busy ? "Saving…" : "Save"}</Button></div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
