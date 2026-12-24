import { PERMISSIONS, WHATSAPP_MESSAGE_STATUSES, type ShortageStatus, type ShortageView, type UnreachedReason } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { CheckCircleIcon, ClockIcon, CloseIcon, WarningIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { BillingHeader, FilterTile, Pill, type PillTone } from "../../features/billing/look";
import { formatDay } from "../../features/billing/ui";
import { describeShortage } from "../../features/shortages/KitchenShortages";
import { SHORTAGE_STATUS } from "../../features/shortages/labels";
import { authorizeShortage, listShortageRecipients, dismissShortage, listShortages } from "../../features/shortages/shortages.api";
import { initials } from "../../features/students/StudentList";
import { STATUS } from "../../features/whatsapp/labels";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

type Decision = { shortage: ShortageView; action: "authorize" | "dismiss" };

const STATUS_PILL: Record<ShortageStatus, PillTone> = { REPORTED: "due", AUTHORIZED: "stone", DISMISSED: "stone" };
const MEAL_CHIP: Record<ShortageStatus, string> = { REPORTED: "bg-[#fdf6e9] text-[#8a5a12]", AUTHORIZED: "bg-[#eef0f7] text-[#3b4a7a]", DISMISSED: "bg-[#f3ece2] text-[#5b4636]" };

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
  const [show, setShow] = useState<ShortageStatus | "all">("all");

  if (!can(membership.role, PERMISSIONS.SHORTAGES_AUTHORIZE)) return <Alert tone="info">Your role cannot decide on shortages.</Alert>;

  const items = list.data?.items ?? [];
  const count = (s: ShortageStatus) => items.filter((i) => i.status === s).length;
  const shown = show === "all" ? items : items.filter((i) => i.status === show);
  const pick = (s: ShortageStatus) => setShow(show === s ? "all" : s);
  const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: list.data?.timeZone }) : null);

  return (
    <div className="space-y-6">
      <BillingHeader title="Shortages" description={list.data ? `${formatDay(list.data.date)} · reported by the kitchen` : "Reported by the kitchen."} />
      {list.data && list.data.deliveryEnabled === false ? (
        <div role="note" className="flex items-start gap-3 rounded-[1.25rem] border border-[#f0ddb5] bg-[#fdf6e9] px-4 py-3.5">
          <WarningIcon className="mt-0.5 size-5 shrink-0 text-[#8a5a12]" aria-hidden="true" />
          <div className="text-[0.8125rem] text-[#5b4636]">
            <p className="font-semibold">WhatsApp is switched off</p>
            <p>No message is being sent to anyone. Tell students in person.</p>
          </div>
        </div>
      ) : null}
      {list.isPending ? (
        <ListSkeleton label="Loading shortages…" rows={2} />
      ) : list.isError ? (
        <>
          <Alert tone="error">{describeError(list.error).message}</Alert>
          <Button onClick={() => void list.refetch()}>Try again</Button>
        </>
      ) : items.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-[#e7ddd0] px-6 py-8 text-center text-sm text-[#6b6158]">No shortage has been reported today.</p>
      ) : (
        <>
          <div role="group" aria-label="Show" className="grid gap-3.5 sm:grid-cols-3">
            <FilterTile label="Waiting for you" value={count("REPORTED")} hint="Reported, not decided" icon={ClockIcon} tone="brand" picked={show === "REPORTED"} onPick={() => pick("REPORTED")} />
            <FilterTile label="Students notified" value={count("AUTHORIZED")} hint="Notice sent on WhatsApp" icon={CheckCircleIcon} tone="stone" picked={show === "AUTHORIZED"} onPick={() => pick("AUTHORIZED")} />
            <FilterTile label="Dismissed" value={count("DISMISSED")} hint="Nobody was told" icon={CloseIcon} tone="stone" picked={show === "DISMISSED"} onPick={() => pick("DISMISSED")} />
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-[#6b6158]">Nothing here today.</p>
          ) : (
            <ul aria-label="Shortages" className="space-y-4">
              {shown.map((s) => (
                <li
                  key={s.id}
                  aria-label={describeShortage(s)}
                  className={`space-y-3.5 rounded-[1.75rem] border bg-white px-5 py-5 ${s.status === "REPORTED" ? "border-[#f3d3ca] shadow-[0_0_0_3px_var(--color-brand-50)]" : "border-[#efe6da]"} ${s.status === "DISMISSED" ? "opacity-80" : ""}`}
                >
                  <div className="flex flex-wrap items-start gap-3.5">
                    <span aria-hidden="true" className={`grid size-12 shrink-0 place-items-center rounded-2xl font-display text-lg font-semibold ${MEAL_CHIP[s.status]}`}>
                      {s.mealName.charAt(0)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-display text-[1.375rem] font-semibold text-charcoal">{s.mealName}</h2>
                        <Pill tone={STATUS_PILL[s.status]}>{SHORTAGE_STATUS[s.status].label}</Pill>
                      </div>
                      <p className="mt-1 text-[0.9375rem] font-semibold text-charcoal">Short on: {s.itemNames.length ? s.itemNames.join(", ") : "the whole meal"}</p>
                      <p className="mt-0.5 text-[0.8125rem] text-[#6b6158]">
                        {[`Reported by ${s.reportedByName}`, time(s.reportedAt), s.decidedByName ? `decided by ${s.decidedByName}` : null, s.decidedByName ? time(s.decidedAt) : null].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    {s.status === "REPORTED" ? (
                      <div className="flex flex-wrap gap-2">
                        <Button onClick={() => setPending({ shortage: s, action: "dismiss" })}>Dismiss</Button>
                        <Button variant="primary" onClick={() => setPending({ shortage: s, action: "authorize" })}>
                          Notify students
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {s.status === "AUTHORIZED" ? <Notices shortage={s} messId={messId} /> : null}
                </li>
              ))}
            </ul>
          )}
        </>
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
  NOT_SENT: "Not sent",
};

const COUNT_TONE: Record<string, string> = { success: "text-leaf-dark", danger: "text-brand-700", info: "text-[#3b4a7a]", neutral: "text-[#5b4636]", warning: "text-[#8a5a12]" };

/** Who still needs to hear it from a person. Names only; the messwala opens the student for more. */
function Unreached({ shortage, messId }: { shortage: ShortageView; messId: string }) {
  const q = useQuery({
    queryKey: ["mess", messId, "shortages", shortage.id, "recipients"],
    queryFn: ({ signal }) => listShortageRecipients(messId, shortage.id, signal),
    refetchInterval: 30_000,
  });
  if (q.isPending) return <p className="text-sm text-[#6b6158]">Checking who needs telling…</p>;
  if (q.isError) return <Alert tone="error">{describeError(q.error).message}</Alert>;
  const students = q.data.students ?? [];
  return (
    <div className={`space-y-2.5 rounded-[1.25rem] border px-4 py-3.5 ${students.length ? "border-[#f3d3ca]" : "border-[#efe6da]"}`}>
      <p className={`text-[0.9375rem] font-bold ${students.length ? "text-brand-700" : "text-charcoal"}`}>{students.length ? `Tell in person (${students.length})` : "Nobody is left to tell in person."}</p>
      {q.data.waiting ? <p className="text-xs text-[#6b6158]">{`${q.data.waiting} message(s) still waiting to be sent.`}</p> : null}
      {students.length ? (
        <ul aria-label="Tell in person" className="grid max-h-72 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
          {students.map((s) => (
            <li key={s.memberId} className="flex items-center gap-2.5 rounded-2xl bg-cream px-2.5 py-2">
              <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-[#f3ece2] text-xs font-bold text-[#5b4636]">
                {initials(s.studentName)}
              </span>
              <span className="min-w-0">
                <Link to={`/m/${encodeURIComponent(messId)}/students/${s.memberId}`} className="block truncate text-[0.8125rem] font-semibold text-charcoal hover:text-brand-700 hover:underline">
                  {s.studentName}
                </Link>
                <span className="block text-xs text-brand-700">{UNREACHED[s.reason]}</span>
              </span>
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
    <div className="space-y-3">
      <ul aria-label="Notice delivery" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <li className="rounded-2xl bg-cream px-3.5 py-3">
          <p className="text-xs text-[#5b524a]">Students targeted</p>
          <p className="mt-1 font-display text-2xl leading-none font-semibold text-charcoal">{shortage.targetCount ?? 0}</p>
        </li>
        {shown.map((st) => (
          <li key={st} className="rounded-2xl bg-cream px-3.5 py-3">
            <p className="text-xs text-[#5b524a]">
              {STATUS[st].label}
              <span className="sr-only">: </span>
            </p>
            <p className={`mt-1 font-display text-2xl leading-none font-semibold ${COUNT_TONE[STATUS[st].tone] ?? "text-charcoal"}`}>{counts?.[st] ?? 0}</p>
          </li>
        ))}
      </ul>
      {counts && counts.FAILED > 0 ? <Alert tone="error">{`${counts.FAILED} message(s) could not be delivered.`}</Alert> : null}
      <Unreached shortage={shortage} messId={messId} />
    </div>
  );
}
