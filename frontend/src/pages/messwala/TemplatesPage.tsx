import { PERMISSIONS, type TemplateSummaryResponse } from "@aaharvatika/shared";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ImageSurface } from "../../components/ui/ImageSurface";
import { buttonClass, glassDark } from "../../components/ui/styles";
import { IMAGES, templateCover } from "../../lib/images";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { CreateTemplateDialog } from "../../features/templates/CreateTemplateDialog";
import { describeTemplateError } from "../../features/templates/template-errors";
import { useTemplateActions, useTemplates } from "../../features/templates/templates.queries";
import { formatDate } from "../../lib/format";
import { useMess } from "../../routes/mess-context";

export const templatesPath = (messId: string) => `/m/${encodeURIComponent(messId)}/menus/templates`;
export const templatePath = (messId: string, templateId: string) => `${templatesPath(messId)}/${encodeURIComponent(templateId)}`;

export function TemplateBadges({ template }: { template: Pick<TemplateSummaryResponse, "isDefault" | "archived"> }) {
  return (
    <>
      {template.isDefault ? <Badge tone="brand">Default</Badge> : null}
      {template.archived ? <Badge tone="neutral">Archived</Badge> : null}
    </>
  );
}

type Dialog = { kind: "create"; copyFrom?: TemplateSummaryResponse } | { kind: "archive"; template: TemplateSummaryResponse } | null;

export function TemplatesPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  const navigate = useNavigate();
  const toast = useToast();
  const [showArchived, setShowArchived] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);

  const canManage = can(role, PERMISSIONS.MENUS_MANAGE);
  const suspended = messStatus === "SUSPENDED";
  const templates = useTemplates(messId, showArchived, canManage && !suspended);
  // Everything that can be copied, archived ones included, for the "Start from" list.
  const copyable = useTemplates(messId, true, canManage && !suspended && dialog?.kind === "create");
  const actions = useTemplateActions(messId);

  if (!canManage) return <Alert tone="info" title="Menu templates">Your role cannot manage menu templates.</Alert>;

  const closeDialog = () => {
    setDialog(null);
    actions.archive.reset();
  };
  const restore = (t: TemplateSummaryResponse) =>
    actions.restore.mutate(t.id, {
      onSuccess: () => toast.show("success", `${t.name} was restored.`),
      onError: (error) => toast.show("error", describeTemplateError(error).message),
    });

  const data = templates.data;
  return (
    <div className="space-y-5">
      <PageHeader
        title="Menu templates"
        description="Weekly plans you can use when publishing menus. Editing a template never changes a published menu."
        actions={
          !suspended ? (
            <Button variant="primary" onClick={() => setDialog({ kind: "create" })}>
              New template
            </Button>
          ) : null
        }
      />

      {suspended ? (
        <Alert tone="warning" title="This mess is suspended">
          Menu templates cannot be viewed or changed while a mess is suspended.
        </Alert>
      ) : (
        <>
          <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm text-slate-700">
            <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} className="size-4 accent-brand-600" />
            Show archived templates
          </label>

          <section aria-label="Templates" aria-busy={templates.isFetching}>
            {templates.isPending ? (
              <ListSkeleton label="Loading templates…" rows={3} />
            ) : templates.isError ? (
              <div className="space-y-3">
                <Alert tone="error" title="Could not load templates">
                  {describeTemplateError(templates.error).message}
                </Alert>
                <Button onClick={() => void templates.refetch()}>Try again</Button>
              </div>
            ) : data && data.items.length > 0 ? (
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {data.items.map((t) => (
                  // Full-bleed cover (illustrative only: a template has no photo of its own; see templateCover).
                  <ImageSurface
                    as="li"
                    key={t.id}
                    src={templateCover(t.id)}
                    hoverZoom
                    imgFilter={t.archived ? "grayscale" : ""}
                    className="flex min-h-[19rem] flex-col justify-end p-3"
                  >
                    <div className={`${glassDark} space-y-3 p-4`}>
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link to={templatePath(messId, t.id)} className="text-base font-semibold text-white underline-offset-4 transition-colors hover:underline">
                            {t.name}
                          </Link>
                          <TemplateBadges template={t} />
                        </div>
                        {t.description ? <p className="line-clamp-2 text-sm text-white/85">{t.description}</p> : null}
                        <p className="text-xs text-white/75">{t.mealCount === 0 ? "Nothing planned yet" : `${t.mealCount} ${t.mealCount === 1 ? "meal" : "meals"} planned`}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link to={templatePath(messId, t.id)} aria-label={`${t.archived ? "View" : "Edit"} ${t.name}`} className={buttonClass("primary", "sm")}>
                          {t.archived ? "View" : "Edit"}
                        </Link>
                        <Button size="sm" variant="glass" onClick={() => setDialog({ kind: "create", copyFrom: t })} aria-label={`Make a copy of ${t.name}`}>
                          Make a copy
                        </Button>
                        {t.archived ? (
                          <Button
                            size="sm"
                            variant="glass"
                            className="ml-auto"
                            onClick={() => restore(t)}
                            loading={actions.restore.isPending && actions.restore.variables === t.id}
                            aria-label={`Restore ${t.name}`}
                          >
                            Restore
                          </Button>
                        ) : (
                          <Button size="sm" variant="glass" className="ml-auto" onClick={() => setDialog({ kind: "archive", template: t })} aria-label={`Archive ${t.name}`}>
                            Archive
                          </Button>
                        )}
                      </div>
                    </div>
                  </ImageSurface>
                ))}
              </ul>
            ) : (
              <EmptyState
                title={showArchived ? "No templates" : "No templates yet"}
                image={IMAGES.emptyStates.noTemplates}
                action={
                  <Button variant="primary" onClick={() => setDialog({ kind: "create" })}>
                    New template
                  </Button>
                }
              >
                Create a weekly plan: for each day, what is served at each meal.
              </EmptyState>
            )}
            {templates.isFetching && !templates.isPending ? <p className="mt-2 text-xs text-slate-600">Updating…</p> : null}
          </section>
        </>
      )}

      {dialog?.kind === "create" ? (
        <CreateTemplateDialog
          messId={messId}
          templates={copyable.data?.items ?? (dialog.copyFrom ? [dialog.copyFrom] : [])}
          {...(dialog.copyFrom ? { copyFrom: dialog.copyFrom } : {})}
          onClose={closeDialog}
          onCreated={(created) => {
            closeDialog();
            toast.show("success", `${created.name} was created.`);
            void navigate(templatePath(messId, created.id));
          }}
        />
      ) : null}

      {dialog?.kind === "archive" ? (
        <ArchiveTemplateDialog
          template={dialog.template}
          pending={actions.archive.isPending}
          error={actions.archive.error}
          onCancel={closeDialog}
          onConfirm={() =>
            actions.archive.mutate(dialog.template.id, {
              onSuccess: () => {
                toast.show("success", `${dialog.template.name} was archived.`);
                closeDialog();
              },
            })
          }
        />
      ) : null}
    </div>
  );
}

export function ArchiveTemplateDialog(props: {
  template: Pick<TemplateSummaryResponse, "name" | "isDefault">;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { template } = props;
  return (
    <ConfirmDialog
      title={`Archive ${template.name}?`}
      confirmLabel="Archive"
      pending={props.pending}
      error={props.error}
      describe={describeTemplateError}
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    >
      <p>It disappears from the list of templates. Its weekly plan is kept, and you can restore it later.</p>
      <p>Menus already published from it do not change.</p>
      {template.isDefault ? (
        <p>
          <strong>This is the default template.</strong> Archiving it means the mess has no default template until you choose another.
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
