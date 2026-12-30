import { PERMISSIONS } from "@aaharvatika/shared";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { kitchenQrUrl } from "../../features/dine-in/dine-in.api";
import { useKitchenQr, useKitchenQrActions } from "../../features/dine-in/dine-in.queries";
import { QrDisplay } from "../../features/dine-in/QrDisplay";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/**
 * The kitchen QR: one per mess, printed and put up at the dining counter. Students scan it, type their registered
 * number and enter the one-time code their mess sends on WhatsApp; then they see their own meals for the day.
 * The code identifies the mess only. It holds no student and no password, so a photo of it gives nobody access.
 */
export function KitchenQrPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.STUDENTS_MANAGE)) {
    return (
      <Alert tone="info" title="Kitchen QR code">
        Your role cannot manage the kitchen QR code.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="This mess is not active">
        The kitchen QR code can be used once this mess is active.
      </Alert>
    );
  }
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Students" title="Kitchen QR code" />
      <QrSection messId={membership.messId} messName={membership.messName} />
      <Instructions messId={membership.messId} />
    </div>
  );
}

type Dialog = "regenerate" | "revoke" | null;

function QrSection({ messId, messName }: { messId: string; messName: string }) {
  const qr = useKitchenQr(messId);
  const actions = useKitchenQrActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const url = qr.data?.qr ? kitchenQrUrl(qr.data.qr.token) : null;

  if (qr.isPending) return <ListSkeleton label="Loading the QR code…" rows={1} />;
  if (qr.isError) {
    return (
      <>
        <Alert tone="error">{describeError(qr.error).message}</Alert>
        <Button onClick={() => void qr.refetch()}>Try again</Button>
      </>
    );
  }
  return (
    <Section title="Dining counter QR code">
      <p className="mb-3 text-sm text-slate-600">
        Print it and put it where students eat. Scanning it opens a page for <strong>{messName}</strong> where a student enters their phone number, gets a one-time code by SMS, and their meal is recorded as collected. The kitchen can still record a meal by hand.
      </p>
      {!url ? (
        <>
          {actions.regenerate.error ? <Alert tone="error" className="mb-3">{describeError(actions.regenerate.error).message}</Alert> : null}
          <Button variant="primary" loading={actions.regenerate.isPending} onClick={() => actions.regenerate.mutate()}>
            Create the QR code
          </Button>
        </>
      ) : (
        <QrDisplay messName={messName} url={url}>
          <Button loading={actions.share.isPending} onClick={() => actions.share.mutate(undefined, { onSuccess: (r) => toast.show("success", r.recipients > 0 ? `Kitchen staff notified (${r.recipients}).` : "No kitchen staff to notify yet. Add them under Staff.") })}>
            Send to kitchen staff
          </Button>
          <Button onClick={() => (actions.regenerate.reset(), setDialog("regenerate"))}>Replace…</Button>
          <Button variant="danger" onClick={() => (actions.revoke.reset(), setDialog("revoke"))}>
            Turn off…
          </Button>
        </QrDisplay>
      )}
      {url && qr.data?.qr ? (
        <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-[#C74732]"
            checked={qr.data.qr.autoApprove}
            disabled={actions.settings.isPending}
            onChange={(e) => actions.settings.mutate({ autoApprove: e.target.checked })}
          />
          <span>
            <strong>Let new students join straight from the QR.</strong> Off (recommended): a new student asks to join and you approve them under Students, so a printed QR cannot hand out meals to strangers. On: anyone who proves their number is enrolled and served at once.
          </span>
        </label>
      ) : null}
      {actions.settings.error ? <Alert tone="error" className="mt-3">{describeError(actions.settings.error).message}</Alert> : null}
      {actions.share.error ? <Alert tone="error" className="mt-3">{describeError(actions.share.error).message}</Alert> : null}
      {dialog === "regenerate" ? (
        <ConfirmDialog
          title="Replace the kitchen QR code"
          confirmLabel="Replace QR code"
          pending={actions.regenerate.isPending}
          error={actions.regenerate.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.regenerate.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "New QR code ready. Print it again.")) })}
        >
          The current QR code stops working at once, including printed copies. Students already signed in stay signed in. Your kitchen staff are told it was replaced.
        </ConfirmDialog>
      ) : null}
      {dialog === "revoke" ? (
        <ConfirmDialog
          title="Turn off the kitchen QR code"
          confirmLabel="Turn off"
          tone="danger"
          pending={actions.revoke.isPending}
          error={actions.revoke.error}
          onCancel={() => setDialog(null)}
          onConfirm={() => actions.revoke.mutate(undefined, { onSuccess: () => (setDialog(null), toast.show("success", "The QR code is off.")) })}
        >
          Printed copies stop working. You can create a new one at any time.
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}

function Instructions({ messId }: { messId: string }) {
  return (
    <Section title="How to put it up">
      <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
        <li>Choose <strong>Print or save as PDF</strong> and print on A4. Colour is best, but black and white scans too.</li>
        <li>Put it at the dining counter or on the wall where students queue, at eye level, in good light and not behind glass that glares.</li>
        <li>Students scan it with the phone camera, enter the number you have for them and the 6-digit code you send on WhatsApp.</li>
        <li>Choose <strong>Send to kitchen staff</strong>: they get a notification that opens the QR so they can print it too.</li>
        <li>The kitchen then confirms each meal on their screen. Students do not scan anything at the counter.</li>
      </ol>
      <p className="mt-3 text-sm text-slate-600">
        Students must have your WhatsApp number connected and have confirmed it once.{" "}
        <Link to={`/m/${messId}/whatsapp`} className={linkClass}>
          WhatsApp settings
        </Link>
      </p>
      <p className="mt-2 text-sm text-slate-600">If the poster is lost or someone misuses it, use <strong>Replace</strong> above: the old one stops working immediately.</p>
    </Section>
  );
}
