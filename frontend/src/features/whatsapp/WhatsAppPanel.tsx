import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { useToast } from "../../components/ui/Toast";
import { describeError } from "../../lib/errors";
import { formatDateTime } from "../../lib/format";
import { STATE } from "./labels";
import { WhatsAppMessageList } from "./WhatsAppMessages";
import { useStudentWhatsApp, useWhatsAppActions } from "./whatsapp.queries";

/**
 * A student's WhatsApp on the student page (W1–W2): opt-in state, the one-time code to hand over in person, a
 * recorded opt-out, consent history and recent messages with their delivery state. WhatsApp is optional: it never
 * changes whether the student may eat.
 */
export function WhatsAppPanel({ messId, studentId, studentName, canManage }: { messId: string; studentId: string; studentName: string; canManage: boolean }) {
  const query = useStudentWhatsApp(messId, studentId);
  const actions = useWhatsAppActions(messId, studentId);
  const toast = useToast();
  const [confirmOptOut, setConfirmOptOut] = useState(false);
  const code = actions.invite.data;

  return (
    <section aria-labelledby="whatsapp-heading" className="rounded-lg border border-line bg-white shadow-card p-5">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="whatsapp-heading" className="text-base font-semibold">
          WhatsApp
        </h2>
        {query.data ? <Badge tone={STATE[query.data.state].tone}>{STATE[query.data.state].label}</Badge> : null}
      </div>

      {query.isPending ? <p className="text-sm text-slate-600">Loading WhatsApp…</p> : null}
      {query.isError ? (
        <div className="text-sm text-red-800">
          <p>Could not load WhatsApp details. {describeError(query.error).message}</p>
          <Button className="mt-2" onClick={() => void query.refetch()}>
            Reload WhatsApp
          </Button>
        </div>
      ) : null}

      {query.data ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{STATE[query.data.state].text}</p>
          {!query.data.deliveryEnabled ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              WhatsApp is not connected yet: messages wait in the queue and nothing reaches students.
            </p>
          ) : null}
          {query.data.state === "CONFIRMED" && query.data.confirmedAt ? <p className="text-sm text-slate-600">{`Opted in on ${formatDateTime(query.data.confirmedAt)}.`}</p> : null}
          {query.data.state === "OPTED_OUT" && query.data.optedOutAt ? <p className="text-sm text-slate-600">{`Opted out on ${formatDateTime(query.data.optedOutAt)}.`}</p> : null}

          {code ? (
            <div role="status" className="rounded-md border border-brand-200 bg-brand-50 px-4 py-3 text-sm">
              <p className="font-medium">{`Give this code to ${studentName} in person. It is shown only once.`}</p>
              <p className="my-2 font-mono text-2xl font-semibold tracking-widest" aria-label="Opt-in code">
                {code.code}
              </p>
              <p>{`From their enrolled number, they send “${code.instruction}” to the mess WhatsApp number. The code works until ${formatDateTime(code.expiresAt)}.`}</p>
            </div>
          ) : query.data.invite ? (
            <p className="text-sm text-slate-600">{`A code was given on ${formatDateTime(query.data.invite.createdAt)}; it works until ${formatDateTime(query.data.invite.expiresAt)}.`}</p>
          ) : null}

          {canManage && query.data.state !== "INACTIVE" ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              {query.data.state !== "CONFIRMED" ? (
                <Button variant="primary" disabled={actions.invite.isPending} onClick={() => actions.invite.mutate()}>
                  {query.data.state === "NOT_INVITED" ? "Create opt-in code" : "Create a new code"}
                </Button>
              ) : null}
              {query.data.invite && !code ? (
                <Button
                  disabled={actions.revoke.isPending}
                  onClick={() => actions.revoke.mutate(undefined, { onSuccess: () => toast.show("success", "The code no longer works.") })}
                >
                  Cancel the code
                </Button>
              ) : null}
              {query.data.state === "CONFIRMED" ? <Button onClick={() => setConfirmOptOut(true)}>Record opt-out</Button> : null}
            </div>
          ) : null}
          {actions.invite.isError ? <p className="text-sm text-red-800">{describeError(actions.invite.error).message}</p> : null}
          {actions.revoke.isError ? <p className="text-sm text-red-800">{describeError(actions.revoke.error).message}</p> : null}

          {query.data.consents.length > 0 ? (
            <div>
              <h3 className="mb-1 text-sm font-semibold">Consent history</h3>
              <ul aria-label="WhatsApp consent history" className="space-y-1 text-sm text-slate-700">
                {query.data.consents.map((c, i) => (
                  <li key={`${c.at}-${i}`}>
                    {c.kind === "OPT_IN" ? "Opted in" : "Opted out"}
                    {c.source === "STUDENT_WHATSAPP" ? " by the student on WhatsApp" : ` — recorded by ${c.recordedByName ?? "a messwala"}`}
                    {`, ${formatDateTime(c.at)}`}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div>
            <h3 className="mb-1 text-sm font-semibold">Recent messages</h3>
            <WhatsAppMessageList messages={query.data.messages} label="WhatsApp messages" />
          </div>
        </div>
      ) : null}

      {confirmOptOut ? (
        <ConfirmDialog
          title="Record WhatsApp opt-out?"
          confirmLabel="Record opt-out"
          tone="danger"
          pending={actions.optOut.isPending}
          error={actions.optOut.error}
          onCancel={() => {
            setConfirmOptOut(false);
            actions.optOut.reset();
          }}
          onConfirm={() =>
            actions.optOut.mutate(undefined, {
              onSuccess: () => {
                setConfirmOptOut(false);
                toast.show("success", "Opt-out recorded. No more WhatsApp messages will be sent.");
              },
            })
          }
        >
          <p>Only do this when the student asked you to stop WhatsApp messages. Waiting messages are cancelled. Meals and the meal plan are not affected.</p>
          <p className="mt-2">To start again, the student needs a new code from you.</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
