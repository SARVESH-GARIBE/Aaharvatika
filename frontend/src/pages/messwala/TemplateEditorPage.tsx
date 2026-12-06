import { MENU_LIMITS, PERMISSIONS, type TemplateResponse } from "@aaharvatika/shared";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { CellEditorDialog } from "../../features/templates/CellEditorDialog";
import { CreateTemplateDialog } from "../../features/templates/CreateTemplateDialog";
import { archivedCells, buildSaveRequest, cellKey, draftFromTemplate, isDirty, summarize, weekdayName, type Draft, type DraftCell } from "../../features/templates/grid-state";
import { conflictRevision, describeTemplateError, isNameTaken } from "../../features/templates/template-errors";
import { useActiveMealTypes, useTemplate, useTemplateActions } from "../../features/templates/templates.queries";
import { WeekGrid, type GridMealType } from "../../features/templates/WeekGrid";
import { ApiError } from "../../lib/api-client";
import { formatDateTime } from "../../lib/format";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";
import { useUnsavedChanges } from "../../routes/unsaved-changes";
import { ArchiveTemplateDialog, TemplateBadges, templatePath, templatesPath } from "./TemplatesPage";
import { controlBase } from "../../components/ui/styles";

const field = `mt-1.5 ${controlBase}`;

type Dialog = "archive" | "copy" | "overwrite" | "discard" | null;

export function TemplateEditorPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  const { templateId = "" } = useParams();
  const canManage = can(role, PERMISSIONS.MENUS_MANAGE);
  const suspended = messStatus === "SUSPENDED";

  if (!canManage) return <Alert tone="info" title="Menu templates">Your role cannot manage menu templates.</Alert>;
  if (suspended) {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Menu templates cannot be viewed or changed while a mess is suspended.
      </Alert>
    );
  }
  // Keyed by template: opening another template starts with a fresh draft.
  return <Editor key={templateId} messId={messId} templateId={templateId} />;
}

function Editor({ messId, templateId }: { messId: string; templateId: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const template = useTemplate(messId, templateId);
  const mealTypes = useActiveMealTypes(messId);
  const actions = useTemplateActions(messId);

  /** The saved version the draft started from: its revision is what a save claims to be based on. */
  const [base, setBase] = useState<TemplateResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<{ weekday: number; type: GridMealType } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; description?: string }>({});
  const [saveError, setSaveError] = useState<{ message: string; requestId?: string; reload?: boolean } | null>(null);
  /** The revision someone else saved, after a 409 REVISION_CONFLICT. */
  const [conflict, setConflict] = useState<number | null>(null);
  const [reloading, setReloading] = useState(false);

  const start = (saved: TemplateResponse) => {
    setBase(saved);
    setDraft(draftFromTemplate(saved));
    setInvalid([]);
    setFieldErrors({});
    setSaveError(null);
    setConflict(null);
  };

  // The draft is taken from the server ONCE; later background refreshes never overwrite what is being typed.
  useEffect(() => {
    if (template.data && base === null) start(template.data);
  }, [template.data, base]);

  const dirty = useMemo(() => (draft && base ? isDirty(draft, base) : false), [draft, base]);
  // In-app links that leave this screen (the main navigation, "All templates") ask first while dirty.
  const confirmLeave = useUnsavedChanges(dirty);

  // Warn before closing the tab or reloading with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (template.isPending || mealTypes.isPending || (template.data && !base)) return <ListSkeleton label="Loading template…" rows={4} />;
  if (template.isError) {
    if (template.error instanceof ApiError && template.error.status === 404) return <NotFound message="This template does not exist in this mess." />;
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load this template">
          {describeTemplateError(template.error).message}
        </Alert>
        <Button onClick={() => void template.refetch()}>Try again</Button>
      </div>
    );
  }
  if (mealTypes.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load the meal types">
          {describeTemplateError(mealTypes.error).message}
        </Alert>
        <Button onClick={() => void mealTypes.refetch()}>Try again</Button>
      </div>
    );
  }
  if (!base || !draft) return null;

  const archived = base.archived;
  // Columns: the mess's active meal types, plus any type the draft still holds that the list no longer shows.
  const columns: GridMealType[] = mealTypes.data.items.map((t) => ({ id: t.id, name: t.name }));
  for (const meal of base.meals) {
    if (!meal.mealTypeArchived && !columns.some((c) => c.id === meal.mealTypeId) && draft.cells[cellKey(meal.weekday, meal.mealTypeId)]) {
      columns.push({ id: meal.mealTypeId, name: meal.mealTypeName });
    }
  }
  const kept = archivedCells(base);

  /** Reads the latest saved version and starts again from it (unsaved changes are dropped). */
  async function reload() {
    setReloading(true);
    try {
      const [fresh] = await Promise.all([template.refetch(), mealTypes.refetch()]);
      if (fresh.data) start(fresh.data);
    } finally {
      setReloading(false);
    }
  }

  function save(expectedRevision: number) {
    if (!draft || actions.save.isPending) return;
    setSaveError(null);
    const built = buildSaveRequest(draft, expectedRevision);
    if (!built.ok) {
      setInvalid(built.cells);
      setFieldErrors({ ...(built.name ? { name: built.name } : {}), ...(built.description ? { description: built.description } : {}) });
      setSaveError({ message: built.cells.length ? "Some meals need fixing (marked in red). Open them to see what is wrong." : "Please check the details and try again." });
      return;
    }
    setInvalid([]);
    setFieldErrors({});
    actions.save.mutate(
      { templateId, body: built.body },
      {
        onSuccess: (saved) => {
          start(saved);
          toast.show("success", "Template saved.");
        },
        onError: (error) => {
          const current = conflictRevision(error);
          if (current !== null) {
            setConflict(current);
            return;
          }
          if (isNameTaken(error)) {
            setFieldErrors({ name: describeTemplateError(error).message });
            return;
          }
          const code = error instanceof ApiError ? error.code : "";
          setSaveError({ ...describeTemplateError(error), reload: code === "MEAL_TYPE_ARCHIVED" || code === "NOT_FOUND" || code === "TEMPLATE_ARCHIVED" });
          if (code === "TEMPLATE_ARCHIVED") void template.refetch();
        },
      },
    );
  }

  const setCell = (key: string, cell: DraftCell | null) =>
    setDraft((current) => {
      if (!current) return current;
      const cells = { ...current.cells };
      if (cell) cells[key] = cell;
      else delete cells[key];
      return { ...current, cells };
    });

  return (
    <div className="space-y-5 pb-24">
      <Link
        to={templatesPath(messId)}
        onClick={(event) => {
          if (!dirty) return;
          event.preventDefault();
          confirmLeave(() => void navigate(templatesPath(messId)));
        }}
        className="text-sm font-medium text-brand-700 underline-offset-4 transition-colors hover:text-brand-800 hover:underline"
      >
        ← All templates
      </Link>

      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold sm:text-[1.65rem]">{base.name}</h1>
          <TemplateBadges template={base} />
        </div>
        <p className="text-xs text-slate-600">
          Version {base.revision} · last saved {formatDateTime(base.updatedAt)}
        </p>
      </header>

      {archived ? (
        <Alert tone="warning" title="This template is archived">
          <p>It cannot be changed. Restore it to edit it again, or make a copy.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="primary"
              loading={actions.restore.isPending}
              onClick={() =>
                actions.restore.mutate(templateId, {
                  onSuccess: (restored) => {
                    start(restored);
                    toast.show("success", `${restored.name} was restored.`);
                  },
                  onError: (error) => toast.show("error", describeTemplateError(error).message),
                })
              }
            >
              Restore
            </Button>
            <Button onClick={() => setDialog("copy")}>Make a copy</Button>
          </div>
        </Alert>
      ) : null}

      {conflict !== null ? (
        <Alert tone="warning" title="Someone else changed this template">
          <p>
            Another messwala saved this template (now version {conflict}) after you opened it. <strong>Your changes are not saved yet.</strong>
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <Button loading={reloading} onClick={() => setDialog("discard")}>
              Load their version
            </Button>
            <Button variant="primary" onClick={() => setDialog("overwrite")}>
              Save mine over theirs
            </Button>
          </div>
        </Alert>
      ) : null}

      <section aria-labelledby="details-heading" className="grid gap-4 rounded-lg border border-line bg-white shadow-card p-5 sm:grid-cols-2">
        <h2 id="details-heading" className="sr-only">
          Details
        </h2>
        <div>
          <label htmlFor="edit-name" className="text-sm font-medium text-slate-800">
            Name
          </label>
          <input
            id="edit-name"
            value={draft.name}
            disabled={archived}
            maxLength={MENU_LIMITS.templateName + 20}
            autoComplete="off"
            aria-invalid={fieldErrors.name ? true : undefined}
            aria-describedby={fieldErrors.name ? "edit-name-error" : undefined}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            className={`${field} ${fieldErrors.name ? "border-red-600" : "border-line-strong"}`}
          />
          {fieldErrors.name ? (
            <p id="edit-name-error" className="mt-1 text-sm text-red-700">
              {fieldErrors.name}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor="edit-description" className="text-sm font-medium text-slate-800">
            Description <span className="font-normal text-slate-600">(optional)</span>
          </label>
          <input
            id="edit-description"
            value={draft.description}
            disabled={archived}
            maxLength={MENU_LIMITS.templateDescription + 20}
            autoComplete="off"
            aria-invalid={fieldErrors.description ? true : undefined}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            className={`${field} ${fieldErrors.description ? "border-red-600" : "border-line-strong"}`}
          />
          {fieldErrors.description ? <p className="mt-1 text-sm text-red-700">{fieldErrors.description}</p> : null}
        </div>
      </section>

      <section aria-labelledby="week-heading" className="space-y-2">
        <h2 id="week-heading" className="text-base font-semibold">
          Weekly plan
        </h2>
        {columns.length === 0 ? (
          <Alert tone="info" title="No meal types">
            This mess has no active meal types, so there is nothing to plan.
          </Alert>
        ) : (
          <WeekGrid
            mealTypes={columns}
            cells={draft.cells}
            invalid={invalid}
            {...(archived ? {} : { onEdit: (weekday: number, type: GridMealType) => setEditing({ weekday, type }) })}
          />
        )}
        <p className="text-xs text-slate-600">
          Saving a template does not change anything already published, and cannot change a meal that is already final.
        </p>
      </section>

      {kept.length > 0 ? (
        <section aria-labelledby="archived-types-heading" className="rounded-lg border border-dashed border-line-strong bg-white/60 p-5">
          <h2 id="archived-types-heading" className="text-base font-semibold">
            Meals for archived meal types
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Kept as they were, but not editable and never published. Restore the meal type to plan these again.
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {kept.map((m) => (
              <li key={cellKey(m.weekday, m.mealTypeId)}>
                <span className="font-medium">
                  {weekdayName(m.weekday)} · {m.mealTypeName}:
                </span>{" "}
                {summarize(m.items.map((i) => i.name))}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {saveError ? (
        <Alert tone="error" title="Not saved">
          <p>{saveError.message}</p>
          {saveError.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {saveError.requestId}</span> : null}
          {saveError.reload ? (
            <Button className="mt-3" loading={reloading} onClick={() => setDialog("discard")}>
              Reload template
            </Button>
          ) : null}
        </Alert>
      ) : null}

      {!archived ? (
        <div className="fixed inset-x-0 bottom-0 z-30 animate-fade-in border-t border-line bg-white/90 px-4 py-3 shadow-raised backdrop-blur sm:px-6 lg:left-64">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2">
            <span className="text-sm text-slate-600" role="status">
              {dirty ? "Unsaved changes" : "All changes saved"}
            </span>
            <div className="ml-auto flex flex-wrap gap-2">
              {dirty ? (
                <Button onClick={() => start(base)}>Discard changes</Button>
              ) : (
                // Copying and archiving work on the SAVED template, so they are offered only when nothing is unsaved.
                <>
                  <Button variant="ghost" onClick={() => setDialog("copy")}>
                    Make a copy
                  </Button>
                  <Button variant="ghost" onClick={() => setDialog("archive")}>
                    Archive
                  </Button>
                </>
              )}
              <Button variant="primary" loading={actions.save.isPending} disabled={!dirty || conflict !== null} onClick={() => save(base.revision)}>
                Save template
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {editing ? (
        <CellEditorDialog
          weekday={editing.weekday}
          mealTypeId={editing.type.id}
          mealTypeName={editing.type.name}
          cell={draft.cells[cellKey(editing.weekday, editing.type.id)]}
          onClose={() => setEditing(null)}
          onApply={(cell) => {
            const key = cellKey(editing.weekday, editing.type.id);
            setCell(key, cell);
            setInvalid((current) => current.filter((k) => k !== key));
            setEditing(null);
          }}
          onRemove={() => {
            const key = cellKey(editing.weekday, editing.type.id);
            setCell(key, null);
            setInvalid((current) => current.filter((k) => k !== key));
            setEditing(null);
          }}
        />
      ) : null}

      {dialog === "overwrite" && conflict !== null ? (
        <ConfirmDialog
          title="Save your version over theirs?"
          confirmLabel="Save mine"
          tone="danger"
          pending={actions.save.isPending}
          error={null}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            const revision = conflict;
            setDialog(null);
            setConflict(null);
            save(revision);
          }}
        >
          <p>Their changes (version {conflict}) will be replaced by exactly what you see on this screen.</p>
          <p>If you are not sure what they changed, load their version instead.</p>
        </ConfirmDialog>
      ) : null}

      {dialog === "discard" ? (
        <ConfirmDialog
          title="Load the latest saved version?"
          confirmLabel="Load latest"
          pending={reloading}
          error={null}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            void reload();
          }}
        >
          <p>{dirty ? "Your unsaved changes on this screen will be lost." : "The template is read again from the server."}</p>
        </ConfirmDialog>
      ) : null}

      {dialog === "archive" ? (
        <ArchiveTemplateDialog
          template={base}
          pending={actions.archive.isPending}
          error={actions.archive.error}
          onCancel={() => {
            setDialog(null);
            actions.archive.reset();
          }}
          onConfirm={() =>
            actions.archive.mutate(templateId, {
              onSuccess: (saved) => {
                setDialog(null);
                start(saved);
                toast.show("success", `${saved.name} was archived.`);
              },
            })
          }
        />
      ) : null}

      {dialog === "copy" ? (
        <CreateTemplateDialog
          messId={messId}
          templates={[base]}
          copyFrom={base}
          onClose={() => setDialog(null)}
          onCreated={(created) => {
            setDialog(null);
            toast.show("success", `${created.name} was created.`);
            void navigate(templatePath(messId, created.id));
          }}
        />
      ) : null}
    </div>
  );
}
