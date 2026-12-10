import { PERMISSIONS } from "@aaharvatika/shared";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { studentMenuUrl } from "../../features/menu-share/menu-share.api";
import { useMenuShare, useMenuShareActions } from "../../features/menu-share/menu-share.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/**
 * The messwala's student menu link: one shareable link that shows this mess's PUBLISHED menus to anyone who has
 * it, with no account or sign-in. The messwala turns it on, replaces it (the old link stops working) or turns it off.
 */
export function StudentMenuLinkPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MENUS_MANAGE)) {
    return (
      <Alert tone="info" title="Student menu link">
        Your role cannot manage the student menu link.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="Waiting for approval">
        The student menu link is available once this mess has been approved.
      </Alert>
    );
  }
  return <MenuLink messId={membership.messId} />;
}

type Dialog = "rotate" | "disable" | null;

function MenuLink({ messId }: { messId: string }) {
  const share = useMenuShare(messId);
  const actions = useMenuShareActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const url = share.data?.token ? studentMenuUrl(share.data.token) : null;

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.show("success", "Link copied.");
    } catch {
      toast.show("error", "Could not copy. Select the link and copy it.");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Menus"
        title="Student menu link"
        description="Share one link so students can see this mess's published menus on their phones — no account or sign-in. It shows published menus only: never drafts, students, staff or billing."
        actions={
          <Link to={`/m/${messId}/menus`} className={linkClass}>
            Back to menus
          </Link>
        }
      />
      {share.isPending ? (
        <ListSkeleton label="Loading the link…" rows={1} />
      ) : share.isError ? (
        <>
          <Alert tone="error">{describeError(share.error).message}</Alert>
          <Button onClick={() => void share.refetch()}>Try again</Button>
        </>
      ) : !url ? (
        <Section title="The link is off">
          <p className="mb-3 text-sm text-slate-700">Turn it on to get a link to share, for example in your students' WhatsApp group.</p>
          {actions.rotate.error ? <Alert tone="error" className="mb-3">{describeError(actions.rotate.error).message}</Alert> : null}
          <Button variant="primary" loading={actions.rotate.isPending} onClick={() => actions.rotate.mutate(undefined, { onSuccess: () => toast.show("success", "Student menu link is on.") })}>
            Turn on the link
          </Button>
        </Section>
      ) : (
        <Section title="The link is on">
          <label className={labelClass} htmlFor="student-menu-link">
            Link
          </label>
          <div className="mt-1 flex flex-col gap-2 sm:flex-row">
            <input id="student-menu-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} className={`${inputClass} font-mono text-sm`} />
            <Button variant="primary" onClick={() => void copy()}>
              Copy link
            </Button>
            <a href={url} target="_blank" rel="noreferrer" className="self-center text-sm font-medium text-brand-700 hover:underline">
              Open
            </a>
          </div>
          <p className="mt-3 text-sm text-slate-600">Anyone with this link can see your published menus. If it reaches people it should not, replace it: the old link stops working at once.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => (actions.rotate.reset(), setDialog("rotate"))}>Replace link…</Button>
            <Button variant="danger" onClick={() => (actions.disable.reset(), setDialog("disable"))}>
              Turn off…
            </Button>
          </div>
        </Section>
      )}
      {dialog === "rotate" ? (
        <ConfirmDialog
          title="Replace the student menu link"
          confirmLabel="Replace link"
          pending={actions.rotate.isPending}
          error={actions.rotate.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.rotate.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "New link ready. Share it with your students.")) })}
        >
          The current link stops working at once. Students will need the new link.
        </ConfirmDialog>
      ) : null}
      {dialog === "disable" ? (
        <ConfirmDialog
          title="Turn off the student menu link"
          confirmLabel="Turn off"
          tone="danger"
          pending={actions.disable.isPending}
          error={actions.disable.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.disable.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "Student menu link is off.")) })}
        >
          The link stops working at once. You can turn on a new link later.
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
