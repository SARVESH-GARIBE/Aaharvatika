import { PERMISSIONS } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { KitchenQrPanel } from "../../features/student-access/KitchenQrPanel";
import { useKitchenQr, useKitchenQrActions } from "../../features/student-access/student-access.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** The mess's Kitchen QR: shown near the kitchen staff so dine-in students can open their own dashboard. */
export function KitchenQrPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.STUDENTS_MANAGE)) return <Alert tone="info" title="Kitchen QR">Your role cannot manage the Kitchen QR.</Alert>;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Students" title="Kitchen QR" />
      <Body messId={membership.messId} messName={membership.messName} />
    </div>
  );
}

function Body({ messId, messName }: { messId: string; messName: string }) {
  const qr = useKitchenQr(messId);
  const actions = useKitchenQrActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<"replace" | "off" | null>(null);

  if (qr.isPending) return <ListSkeleton label="Loading the Kitchen QR…" rows={1} />;
  if (qr.isError) {
    return (
      <>
        <Alert tone="error">{describeError(qr.error).message}</Alert>
        <Button onClick={() => void qr.refetch()}>Try again</Button>
      </>
    );
  }
  const active = qr.data.qr;
  return (
    <Section title="Shared Kitchen QR">
      <p className="mb-3 text-sm text-slate-600">
        Put this near your kitchen staff. A student scans it with their phone camera, enters their own mobile number and a one-time code, and sees only their own dashboard.
        The QR names your mess only; scanning it never shows or records anything for a student.
      </p>
      {actions.create.error ? <Alert tone="error" className="mb-3">{describeError(actions.create.error).message}</Alert> : null}
      {active ? (
        <>
          <KitchenQrPanel qr={active} messName={messName} />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => setDialog("replace")}>Replace QR…</Button>
            <Button variant="danger" onClick={() => setDialog("off")}>Turn off…</Button>
          </div>
        </>
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-600">There is no Kitchen QR yet.</p>
          <Button variant="primary" loading={actions.create.isPending} onClick={() => actions.create.mutate(undefined, { onSuccess: () => toast.show("success", "Kitchen QR created.") })}>
            Create Kitchen QR
          </Button>
        </>
      )}
      {dialog === "replace" ? (
        <ConfirmDialog
          title="Replace the Kitchen QR"
          confirmLabel="Replace QR"
          pending={actions.create.isPending}
          error={actions.create.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.create.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "New Kitchen QR created. The old one stopped working.")) })}
        >
          The printed QR stops working at once. Print the new one.
        </ConfirmDialog>
      ) : null}
      {dialog === "off" ? (
        <ConfirmDialog
          title="Turn off the Kitchen QR"
          confirmLabel="Turn off"
          tone="danger"
          pending={actions.revoke.isPending}
          error={actions.revoke.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.revoke.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "Kitchen QR turned off.")) })}
        >
          Students cannot open their dashboard from the printed QR until you create a new one.
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
