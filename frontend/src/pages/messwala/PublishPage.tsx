import { PERMISSIONS, type PreviewResponse, type PublishResponse, type TemplateSummaryResponse } from "@aaharvatika/shared";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { menusPath } from "../../features/menu-days/paths";
import { mealHistoryPath, publicationPath, publicationsPath } from "../../features/publishing/paths";
import { PreviewView } from "../../features/publishing/PreviewView";
import { describePublishError, isPreviewStale } from "../../features/publishing/publish-errors";
import {
  CHANGE_NOTE_MAX,
  checkPreviewRequest,
  initialRange,
  nameOf,
  newlyFinal,
  publishLabel,
  SKIP_TEXT,
  type RangeErrors,
} from "../../features/publishing/publish-state";
import type { RangeChoice } from "../../features/publishing/publishing.api";
import { useAllMealTypes, usePublishingActions } from "../../features/publishing/publishing.queries";
import { useTemplates } from "../../features/templates/templates.queries";
import { useMess } from "../../routes/mess-context";
import { GuardedNavLink, useUnsavedChanges } from "../../routes/unsaved-changes";
import { backLinkClass, inputClass, linkClass, textareaClass } from "../../components/ui/styles";
import { DateInput } from "../../components/ui/DateInput";
import { ArrowLeftIcon } from "../../components/ui/icons";

const field = inputClass;
const link = linkClass;
const NO_TEMPLATE = "";

export function PublishPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  if (!can(role, PERMISSIONS.MENUS_MANAGE)) return <Alert tone="info" title="Menus">Your role cannot manage menus.</Alert>;
  if (messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menus cannot be published while a mess is suspended.
      </Alert>
    );
  }
  return <Publish messId={messId} active={messStatus === "ACTIVE"} />;
}

function Publish({ messId, active }: { messId: string; active: boolean }) {
  const [params] = useSearchParams();
  // "Today" comes from the server, never the browser clock.
  const clock = useAllMealTypes(messId);
  const templates = useTemplates(messId, false);

  if (clock.isPending || templates.isPending) return <ListSkeleton label="Loading…" rows={3} />;
  if (clock.isError || templates.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load publishing">
          {describePublishError(clock.error ?? templates.error).message}
        </Alert>
        <Button
          onClick={() => {
            if (clock.isError) void clock.refetch();
            if (templates.isError) void templates.refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  const usable = templates.data.items.filter((t) => !t.archived);
  const fallback = usable.find((t) => t.isDefault)?.id ?? NO_TEMPLATE;
  return <PublishForm messId={messId} active={active} initial={initialRange(params, clock.data.businessDate)} templates={usable} defaultTemplateId={fallback} />;
}

interface Previewed {
  /** Exactly what was previewed: publishing sends this, never the form as edited later. */
  request: RangeChoice;
  response: PreviewResponse;
}

interface FormProps {
  messId: string;
  active: boolean;
  initial: { from: string; to: string };
  templates: TemplateSummaryResponse[];
  defaultTemplateId: string;
}

function PublishForm({ messId, active, initial, templates, defaultTemplateId }: FormProps) {
  const actions = usePublishingActions(messId);
  const toast = useToast();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  // The default template is suggested, never applied silently: the choice is on screen and sent explicitly.
  const [templateId, setTemplateId] = useState(defaultTemplateId);
  const [closedDays, setClosedDays] = useState<"skip" | "include">("skip");
  const [errors, setErrors] = useState<RangeErrors>({});
  const [previewed, setPreviewed] = useState<Previewed | null>(null);
  /** Set after PREVIEW_STALE: why the preview was refreshed. */
  const [stale, setStale] = useState<string[] | null>(null);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{ response: PublishResponse; names: Map<string, string> } | null>(null);

  const label = previewed ? publishLabel(previewed.response.totals) : null;
  // A typed note, or a preview with something to publish, is work that leaving would lose.
  const dirty = note.trim() !== "" || label !== null;
  useUnsavedChanges(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** Any change to what is chosen makes the preview meaningless: it must be run again. */
  const edit = (apply: () => void) => {
    apply();
    setPreviewed(null);
    setStale(null);
    setResult(null);
    actions.preview.reset();
  };

  const runPreview = (request: RangeChoice, before?: PreviewResponse) =>
    actions.preview.mutate(request, {
      onSuccess: (response) => {
        setPreviewed({ request, response });
        if (before) setStale(newlyFinal(before, response));
      },
    });

  const onPreview = () => {
    const checked = checkPreviewRequest({ from, to, templateId: templateId === NO_TEMPLATE ? null : templateId, closedDays });
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setStale(null);
    setResult(null);
    runPreview(checked.body);
  };

  const onPublish = () => {
    if (!previewed) return;
    actions.publish.mutate(
      { ...previewed.request, digest: previewed.response.digest, changeNote: note.trim() === "" ? null : note.trim() },
      {
        onSuccess: (response) => {
          const names = new Map(previewed.response.days.flatMap((d) => d.meals.map((m) => [m.mealTypeId, m.name] as const)));
          setResult({ response, names });
          setPreviewed(null);
          setNote("");
          setConfirming(false);
          toast.show("success", response.created.length > 0 ? "Menus published." : "Nothing needed publishing.");
        },
        onError: (error) => {
          if (!isPreviewStale(error)) return;
          // Something changed (or a meal became final): nothing was written. Show the fresh preview and ask again.
          setConfirming(false);
          actions.publish.reset();
          runPreview(previewed.request, previewed.response);
        },
      },
    );
  };

  const templateName = (id: string | null) => templates.find((t) => t.id === id)?.name ?? "No template";

  return (
    <div className="space-y-5">
      <nav aria-label="Publishing" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <GuardedNavLink to={menusPath(messId)} className={backLinkClass} aria-label="Back to Menu calendar" title="Back to Menu calendar">
          <ArrowLeftIcon className="size-4" />
        </GuardedNavLink>
        <GuardedNavLink to={publicationsPath(messId)} className={`${link} ml-auto`}>
          Publication history
        </GuardedNavLink>
      </nav>

      <PageHeader title="Publish menus" description="Nothing is published until you confirm. Menus are final 30 minutes before service." />

      {!active ? (
        <Alert tone="info" title="This mess is not active yet">
          You can preview menus now. Publishing starts once the mess is approved.
        </Alert>
      ) : null}

      <form
        aria-label="What to publish"
        noValidate
        className="grid gap-4 rounded-xl border border-line bg-white shadow-card p-4 sm:p-5 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          onPreview();
        }}
      >
        <div>
          <label htmlFor="publish-from" className="mb-1.5 block text-sm font-medium text-charcoal">
            From
          </label>
          <DateInput id="publish-from" type="date" value={from} onChange={(e) => edit(() => setFrom(e.target.value))} className={field} aria-invalid={errors.from ? true : undefined} aria-describedby={errors.from ? "publish-from-error" : undefined} />
          {errors.from ? <p id="publish-from-error" className="mt-1 text-sm text-red-700">{errors.from}</p> : null}
        </div>
        <div>
          <label htmlFor="publish-to" className="mb-1.5 block text-sm font-medium text-charcoal">
            To
          </label>
          <DateInput id="publish-to" type="date" value={to} onChange={(e) => edit(() => setTo(e.target.value))} className={field} aria-invalid={errors.to ? true : undefined} aria-describedby={errors.to ? "publish-to-error" : undefined} />
          {errors.to ? <p id="publish-to-error" className="mt-1 text-sm text-red-700">{errors.to}</p> : null}
        </div>
        <div>
          <label htmlFor="publish-template" className="mb-1.5 block text-sm font-medium text-charcoal">
            Template
          </label>
          <select id="publish-template" value={templateId} onChange={(e) => edit(() => setTemplateId(e.target.value))} className={field}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.isDefault ? " (default)" : ""}
              </option>
            ))}
            <option value={NO_TEMPLATE}>No template: only changes made for single days</option>
          </select>
          {errors.other ? <p className="mt-1.5 text-sm text-red-700">{errors.other}</p> : null}
        </div>
        <div>
          <label htmlFor="publish-closed" className="mb-1.5 block text-sm font-medium text-charcoal">
            Closed days
          </label>
          <select id="publish-closed" value={closedDays} onChange={(e) => edit(() => setClosedDays(e.target.value === "include" ? "include" : "skip"))} className={field}>
            <option value="skip">Skip closed days</option>
            <option value="include">Include closed days</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <Button type="submit" variant={previewed ? "secondary" : "primary"} loading={actions.preview.isPending}>
            {previewed ? "Preview again" : "Preview"}
          </Button>
        </div>
      </form>

      {actions.preview.isError ? (
        <Alert tone="error" title="Could not preview">
          {describePublishError(actions.preview.error).message}
        </Alert>
      ) : null}

      {stale ? (
        <Alert tone="warning" title="The preview was refreshed">
          <p>The menus changed since your preview, so nothing was published. Check the refreshed preview and publish again.</p>
          {stale.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {stale.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}

      {result ? <PublishResult messId={messId} result={result.response} names={result.names} /> : null}

      {previewed ? (
        <>
          <PreviewView preview={previewed.response} />
          {active ? (
            <section aria-labelledby="publish-heading" className="space-y-3 rounded-xl border border-line bg-white shadow-card p-4 sm:p-5">
              <h2 id="publish-heading" className="text-base font-semibold">
                Publish
              </h2>
              <div>
                <label htmlFor="publish-note" className="mb-1.5 block text-sm font-medium text-charcoal">
                  Change note (optional)
                </label>
                <textarea id="publish-note" rows={2} maxLength={CHANGE_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className={textareaClass} />
              </div>
              {label ? (
                <Button variant="primary" onClick={() => setConfirming(true)}>
                  {label}
                </Button>
              ) : (
                <p className="text-sm text-slate-600">Nothing to publish: every meal is unchanged, empty, closed, final or without a service time.</p>
              )}
            </section>
          ) : null}
        </>
      ) : null}

      {confirming && previewed && label ? (
        <ConfirmDialog
          title="Publish these menus?"
          confirmLabel="Publish"
          pending={actions.publish.isPending}
          error={actions.publish.error}
          describe={describePublishError}
          onCancel={() => {
            setConfirming(false);
            actions.publish.reset();
          }}
          onConfirm={onPublish}
        >
          <p className="font-medium">{label}.</p>
          <p>
            {formatMenuDate(previewed.request.from)} to {formatMenuDate(previewed.request.to)} · {templateName(previewed.request.templateId)}
          </p>
          {note.trim() ? <p>Change note: {note.trim()}</p> : null}
          <p>Published menus cannot be edited. A later change is published as a new version, and earlier versions stay in the history.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function PublishResult({ messId, result, names }: { messId: string; result: PublishResponse; names: Map<string, string> }) {
  return (
    <section aria-labelledby="result-heading" className="animate-fade-in space-y-3 rounded-xl border border-success-200 bg-success-50 p-5 text-sm text-success-900">
      <h2 id="result-heading" className="text-base font-semibold text-success-900">
        {result.created.length > 0 ? `Published ${result.created.length} ${result.created.length === 1 ? "meal" : "meals"}` : "Nothing was published"}
      </h2>
      {result.created.length === 0 ? <p>Every meal was already published as shown, or could not be published. Nothing was written.</p> : null}
      {result.created.length > 0 ? (
        <div>
          <h3 className="font-medium">Published</h3>
          <ul className="list-disc pl-5">
            {result.created.map((c) => (
              <li key={`${c.date}|${c.mealTypeId}`}>
                <GuardedNavLink to={mealHistoryPath(messId, c.date, c.mealTypeId, c.version)} className={link}>
                  {nameOf(names, c.mealTypeId)} · {formatMenuDate(c.date, "short")} · version {c.version}
                </GuardedNavLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {result.unchanged.length > 0 ? (
        <div>
          <h3 className="font-medium">Unchanged</h3>
          <ul className="list-disc pl-5">
            {result.unchanged.map((u) => (
              <li key={`${u.date}|${u.mealTypeId}`}>
                {nameOf(names, u.mealTypeId)} · {formatMenuDate(u.date, "short")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {result.skipped.length > 0 ? (
        <div>
          <h3 className="font-medium">Skipped</h3>
          <ul className="list-disc pl-5">
            {result.skipped.map((s) => (
              <li key={`${s.date}|${s.mealTypeId}`}>
                {nameOf(names, s.mealTypeId)} · {formatMenuDate(s.date, "short")}: {SKIP_TEXT[s.reason]}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {result.publicationId ? (
        <GuardedNavLink to={publicationPath(messId, result.publicationId)} className={link}>
          View this publication
        </GuardedNavLink>
      ) : null}
    </section>
  );
}
