import { PERMISSIONS, WHATSAPP_MESSAGE_STATUSES, type ShortageView, type UnreachedReason } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { ShortageReports } from "../../features/announcements/ShortageReports";
import { can } from "../../features/auth/permissions";
import { formatDay } from "../../features/billing/ui";
import { describeShortage } from "../../features/shortages/KitchenShortages";
import { SHORTAGE_STATUS } from "../../features/shortages/labels";
import { authorizeShortage, listShortageRecipients, dismissShortage, listShortages } from "../../features/shortages/shortages.api";
import { STATUS } from "../../features/whatsapp/labels";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

type Decision = { shortage: ShortageView; action: "authorize" | "dismiss" };

/**
 * Messwala only (D13): kitchen shortage reports for today. Authorizing queues a fixed WhatsApp notice (D14) to opted-in
 * students expected for the meal who have not collected it; a student who collects before it goes out is not told.
 * Delivery counts are shown as they are: "sent" is not "delivered".
 */
export function ShortagesPage() {
  const { membership } = useMess();
  const { messId } = membership;
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["mess", messId, "shortages"] as const;
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => listShortages(messId, undefined, signal), refetchInterval: 30_000, enabled: can(membership.role, PERMISSIONS.SHORTAGES_AUTHORIZE) });
  const decide = useMutation({
    mutationFn: (d: Decision) => (d.action === "authorize" ? authorizeShortage(messId, d.shortage.id) : dismissShortage(messId, d.shortage.id)),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: ["mess", messId, "today"] })]),
  });
  const [pending, setPending] = useState<Decision | null>(null);

  if (!can(membership.role, PERMISSIONS.SHORTAGES_AUTHORIZE)) return <Alert tone="info">Your role cannot decide on shortages.</Alert>;

  return (
    <div className="space-y-5">
      <PageHeader title="Shortages" description={list.data ? `${formatDay(list.data.date)} · reported by the kitchen` : "Reported by the kitchen."} />
      {list.data && list.data.deliveryEnabled === false ? (
        <Alert tone="warning" title="WhatsApp is switched off">
          No message is being sent to anyone. Tell students in person.
        </Alert>
      ) : null}
      {list.isPending ? (
        <ListSkeleton label="Loading shortages…" rows={2} />
      ) : list.isError ? (
        <>
          <Alert tone="error">{describeError(list.error).message}</Alert>
          <Button onClick={() => void list.refetch()}>Try again</Button>
        </>
      ) : list.data.items.length === 0 ? (
        <p className="text-sm text-slate-600">No shortage has been reported today.</p>
      ) : (
        <ul aria-label="Shortages" className="space-y-3">
          {list.data.items.map((s) => (
            <li key={s.id} aria-label={describeShortage(s)} className="rounded-xl border border-line bg-white p-4 shadow-card">
              <div className="flex flex-wrap items-center gap-2">
                <p className="flex-1 font-medium text-charcoal">{describeShortage(s)}</p>
                <Badge tone={SHORTAGE_STATUS[s.status].tone}>{SHORTAGE_STATUS[s.status].label}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-600">{`Reported by ${s.reportedByName}${s.decidedByName ? ` · decided by ${s.decidedByName}` : ""}`}</p>
              {s.status === "AUTHORIZED" ? <Notices shortage={s} messId={messId} /> : null}
              {s.status === "REPORTED" ? (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <Button variant="primary" onClick={() => setPending({ shortage: s, action: "authorize" })}>
                    Notify students
                  </Button>
                  <Button onClick={() => setPending({ shortage: s, action: "dismiss" })}>Dismiss</Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <ShortageReports messId={messId} />

      {pending ? (
        <ConfirmDialog
          title={pending.action === "authorize" ? "Notify students on WhatsApp?" : "Dismiss this report?"}
          confirmLabel={pending.action === "authorize" ? "Notify students" : "Dismiss"}
          pending={decide.isPending}
          error={decide.error}
          onCancel={() => {
            setPending(null);
            decide.reset();
          }}
          onConfirm={() =>
            decide.mutate(pending, {
              onSuccess: (r) => {
                setPending(null);
                if (r.status !== "AUTHORIZED") toast.show("success", "Report dismissed. Nothing was sent.");
                else if (list.data?.deliveryEnabled === false) toast.show("success", "Saved. WhatsApp is off, so tell students in person.");
                else toast.show("success", `${r.targetCount ?? 0} WhatsApp message(s) queued.`);
              },
            })
          }
        >
          {pending.action === "authorize" ? (
            <>
              <p>{`Students get a short notice naming the meal and what ran short (${describeShortage(pending.shortage)}), addressed to anyone who has not collected yet.`}</p>
              <p>Only students who opted in to WhatsApp, are expected for this meal and have not collected it are told. Anyone who collects before the message goes out is skipped. This cannot be undone.</p>
            </>
          ) : (
            <p>No student is told. This cannot be undone.</p>
          )}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

const UNREACHED: Record<UnreachedReason, string> = {
  NO_WHATSAPP: "No WhatsApp",
  OPTED_OUT: "Opted out",
  DELIVERY_OFF: "WhatsApp is off",
  FAILED: "Delivery failed",
  UNCERTAIN: "Delivery unknown",
  TEMPLATE_REQUIRED: "Template required",
  NOT_SENT: "Not sent",
};

/** Who still needs to hear it from a person. Names only; the messwala opens the student for more. */
function Unreached({ shortage, messId }: { shortage: ShortageView; messId: string }) {
  const q = useQuery({
    queryKey: ["mess", messId, "shortages", shortage.id, "recipients"],
    queryFn: ({ signal }) => listShortageRecipients(messId, shortage.id, signal),
    refetchInterval: 30_000,
  });
  if (q.isPending) return <p className="mt-2 text-slate-500">Checking who needs telling…</p>;
  if (q.isError) return <Alert tone="error">{describeError(q.error).message}</Alert>;
  const students = q.data.students ?? [];
  return (
    <div className="mt-3 border-t border-line pt-2">
      <p className="font-medium text-charcoal">{students.length ? `Tell in person (${students.length})` : "Nobody is left to tell in person."}</p>
      {q.data.waiting ? <p className="text-slate-500">{`${q.data.waiting} message(s) still waiting to be sent.`}</p> : null}
      {students.length ? (
        <ul aria-label="Tell in person" className="mt-1 max-h-56 divide-y divide-line overflow-y-auto">
          {students.map((s) => (
            <li key={s.memberId} className="flex justify-between gap-3 py-1">
              <Link to={`/m/${encodeURIComponent(messId)}/students/${s.memberId}`} className={linkClass}>
                {s.studentName}
              </Link>
              <span className="text-slate-500">{UNREACHED[s.reason]}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Notices({ shortage, messId }: { shortage: ShortageView; messId: string }) {
  const counts = shortage.notices;
  const shown = counts ? WHATSAPP_MESSAGE_STATUSES.filter((st) => counts[st] > 0) : [];
  return (
    <div className="mt-2 text-sm text-slate-700">
      <p>{`${shortage.targetCount ?? 0} student(s) targeted.`}</p>
      {shown.length > 0 ? (
        <ul aria-label="Notice delivery" className="mt-1 flex flex-wrap gap-2">
          {shown.map((st) => (
            <li key={st}>
              <Badge tone={STATUS[st].tone}>{`${STATUS[st].label}: ${counts?.[st] ?? 0}`}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {counts && counts.FAILED > 0 ? <Alert tone="error">{`${counts.FAILED} message(s) could not be delivered.`}</Alert> : null}
      {counts && counts.UNCERTAIN > 0 ? <p className="text-slate-500">{`${counts.UNCERTAIN} message(s) may or may not have arrived. They are not sent again.`}</p> : null}
      <Unreached shortage={shortage} messId={messId} />
    </div>
  );
}
