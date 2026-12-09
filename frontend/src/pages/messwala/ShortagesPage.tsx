import { PERMISSIONS, WHATSAPP_MESSAGE_STATUSES, type ShortageView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { formatDay } from "../../features/billing/ui";
import { describeShortage } from "../../features/shortages/KitchenShortages";
import { SHORTAGE_STATUS } from "../../features/shortages/labels";
import { authorizeShortage, dismissShortage, listShortages } from "../../features/shortages/shortages.api";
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
            <li key={s.id} aria-label={describeShortage(s)} className="rounded-lg border border-line bg-white p-4 shadow-card">
              <div className="flex flex-wrap items-center gap-2">
                <p className="flex-1 font-medium text-charcoal">{describeShortage(s)}</p>
                <Badge tone={SHORTAGE_STATUS[s.status].tone}>{SHORTAGE_STATUS[s.status].label}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-600">{`Reported by ${s.reportedByName}${s.decidedByName ? ` · decided by ${s.decidedByName}` : ""}`}</p>
              {s.status === "AUTHORIZED" ? <Notices shortage={s} /> : null}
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
                toast.show("success", r.status === "AUTHORIZED" ? `${r.targetCount ?? 0} student(s) will be told.` : "Report dismissed. Nothing was sent.");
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

function Notices({ shortage }: { shortage: ShortageView }) {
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
    </div>
  );
}
