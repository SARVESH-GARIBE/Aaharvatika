import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { useToast } from "../../components/ui/Toast";
import { Section } from "../billing/ui";
import { describeError } from "../../lib/errors";
import { formatDateTime } from "../../lib/format";
import { useOwnerLink, useOwnerLinkActions } from "./owner-link.queries";

/**
 * The messwala's own WhatsApp assistant (Phase 2A): link THEIR phone to THEIR account with a one-time code, then ask
 * questions (today's meals, dues, stock…) over WhatsApp. The code is shown once and only its hash is stored;
 * the number is only ever shown masked. Kitchen staff use the same link for their own attendance only (`staff`).
 */
export function OwnerLinkCard({ staff = false }: { staff?: boolean } = {}) {
  const q = useOwnerLink();
  const actions = useOwnerLinkActions();
  const toast = useToast();
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const code = actions.makeCode.data;

  return (
    <Section title={staff ? "Attendance on WhatsApp" : "Your WhatsApp assistant"}>
      {q.isPending ? <p className="text-sm text-slate-600">Loading…</p> : null}
      {q.isError ? (
        <div className="space-y-2">
          <Alert tone="error">{describeError(q.error).message}</Alert>
          <Button onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : null}
      {q.data ? (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={q.data.linked ? "success" : "neutral"}>{q.data.linked ? "Linked" : "Not linked"}</Badge>
            {q.data.linked && q.data.phoneMasked ? <span className="font-mono">{q.data.phoneMasked}</span> : null}
            {q.data.linked && q.data.lastUsedAt ? <span className="text-xs text-slate-600">{`last used ${formatDateTime(q.data.lastUsedAt)}`}</span> : null}
          </div>
          <p className="text-slate-700">
            {staff ? "Link your phone, then send PRESENT to mark yourself present or ATTENDANCE to see your own attendance." : <>Ask about today&apos;s meals, attendance, payments, dues, a student, the menu or low stock from your own phone. You can also record stock used
            or decide a shortage: nothing changes until you reply YES with the code sent to you.</>}
          </p>
          {q.data.linked && !q.data.deliveryEnabled ? (
            <Alert tone="warning" title="Your assistant is paused">
              {staff ? "Your mess's WhatsApp Business number is not connected, so messages to the assistant are not answered." : "Your WhatsApp Business number is not connected, so the assistant cannot answer. Connect it above and it works again with the same linked phone."}
            </Alert>
          ) : null}
          {!q.data.linked && !q.data.deliveryEnabled ? (
            <Alert tone="info" title="Connect your WhatsApp Business number first">
              {staff
                ? "Your mess has not connected its WhatsApp Business number yet, so a link code cannot be made."
                : "The assistant answers from your mess's WhatsApp Business number, so connect it above first. Then you can link your own personal WhatsApp here."}
            </Alert>
          ) : null}

          {code && q.data.deliveryEnabled ? (
            <div role="status" className="rounded-md border border-brand-200 bg-brand-50 px-4 py-3">
              <p className="font-medium">Send this message from your phone to your mess&apos;s connected WhatsApp number. It is shown only once.</p>
              <p className="my-2 font-mono text-2xl font-semibold tracking-widest" aria-label="Link message">
                {code.instruction}
              </p>
              <p>{`It works once, until ${formatDateTime(code.expiresAt)}. Never share it.`}</p>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={actions.makeCode.isPending || !q.data.deliveryEnabled} onClick={() => actions.makeCode.mutate()}>
              {q.data.linked ? "Link a different number" : "Create link code"}
            </Button>
            {q.data.linked ? <Button onClick={() => setConfirmUnlink(true)}>Unlink this number</Button> : null}
          </div>
          {actions.makeCode.isError ? <p className="text-red-800">{describeError(actions.makeCode.error).message}</p> : null}
        </div>
      ) : null}

      {confirmUnlink ? (
        <ConfirmDialog
          title="Unlink your WhatsApp number?"
          confirmLabel="Unlink"
          tone="danger"
          pending={actions.unlink.isPending}
          error={actions.unlink.error}
          onCancel={() => {
            setConfirmUnlink(false);
            actions.unlink.reset();
          }}
          onConfirm={() =>
            actions.unlink.mutate(undefined, {
              onSuccess: () => {
                setConfirmUnlink(false);
                toast.show("success", "Your number is unlinked. The assistant no longer answers it.");
              },
            })
          }
        >
          <p>The assistant stops answering this number at once, and waiting replies are cancelled. You can link a number again with a new code.</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
