import {
  MAX_ANNOUNCEMENT_LENGTH,
  PERMISSIONS,
  RECIPIENT_GROUPS,
  WHATSAPP_MESSAGE_STATUSES,
  type AnnouncementKind,
  type AnnouncementPreviewResponse,
  type PreviewAnnouncementRequest,
  type RecipientGroup,
} from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { DateInput } from "../../components/ui/DateInput";
import { PageHeader } from "../../components/ui/PageHeader";
import { inputClass, labelClass, textareaClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { listAnnouncements, listNotificationMeals, previewAnnouncement, sendAnnouncement } from "../../features/announcements/announcements.api";
import { can } from "../../features/auth/permissions";
import { createClosure } from "../../features/closures/closures.api";
import { formatDay } from "../../features/billing/ui";
import { STATUS } from "../../features/whatsapp/labels";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const KINDS: Record<AnnouncementKind, string> = {
  MEAL_UPDATE: "Meal update",
  FOOD_SHORTAGE: "Food shortage",
  MEAL_CANCELLED: "Meal cancelled",
  ALTERNATIVE_MEAL: "Alternative meal",
  GENERAL: "General announcement",
};

/** Why a group is not (or is) sent, shown under its names. */
const EXPLAIN: Partial<Record<RecipientGroup, string>> = {
  NO_PLAN: "Not sent: without a meal plan on this date they have no entitlement to this meal. Assign a plan under Billing, Subscriptions.",
  NOT_ENTITLED: "Not sent: their plan does not cover this meal on this weekday.",
  REVIEW: "A collection was recorded and then cancelled. Tick “Needs review” above to include them.",
  NO_WHATSAPP: "Not sent: they have not confirmed WhatsApp. Invite them from their student page.",
  MEAL_CANCELLED: "Not sent: the meal is closed.",
};

const GROUPS: Record<RecipientGroup, string> = {
  SEND: "Will receive it",
  REVIEW: "Needs review: collection recorded, then cancelled",
  COLLECTED: "Already collected",
  SKIPPED: "Skipped this meal",
  NOT_ENTITLED: "Plan does not include this meal",
  NO_PLAN: "No meal plan on this date",
  MEAL_CANCELLED: "Meal closed",
  OPTED_OUT: "Opted out of WhatsApp",
  NO_WHATSAPP: "No confirmed WhatsApp",
};

/** Write → see exactly who gets it → confirm. The server recomputes the list and refuses a stale confirmation. */
export function AnnouncementsPage() {
  const { membership } = useMess();
  const { messId } = membership;
  const allowed = can(membership.role, PERMISSIONS.SHORTAGES_AUTHORIZE);
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();

  const initialKind = params.get("kind") as AnnouncementKind | null;
  const [kind, setKind] = useState<AnnouncementKind>(initialKind && initialKind in KINDS ? initialKind : "MEAL_UPDATE");
  const [date, setDate] = useState(params.get("date") ?? "");
  const [mealTypeId, setMealTypeId] = useState(params.get("meal") ?? "");
  const [message, setMessage] = useState(params.get("message") ?? "");
  const [includeReview, setIncludeReview] = useState(false);
  // The preview belongs to exactly what was typed then; any change throws it away.
  const [preview, setPreview] = useState<{ data: AnnouncementPreviewResponse; spec: PreviewAnnouncementRequest; requestId: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [allConfirmed, setAllConfirmed] = useState(false);
  const [closing, setClosing] = useState(false);
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPreview(null);
  };

  const meals = useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listNotificationMeals(messId, signal), enabled: allowed });
  const historyKey = ["mess", messId, "announcements"] as const;
  const history = useQuery({ queryKey: historyKey, queryFn: ({ signal }) => listAnnouncements(messId, signal), refetchInterval: 30_000, enabled: allowed });

  const general = kind === "GENERAL";
  const spec: PreviewAnnouncementRequest = { kind, date: general ? null : date, mealTypeId: general ? null : mealTypeId, message: message.trim(), includeReview };
  const complete = message.trim().length >= 5 && (general || (date !== "" && mealTypeId !== ""));

  const check = useMutation({
    mutationFn: (s: PreviewAnnouncementRequest) => previewAnnouncement(messId, s),
    onSuccess: (data, s) => {
      setAllConfirmed(false);
      setPreview({ data, spec: s, requestId: crypto.randomUUID() });
    },
  });
  const send = useMutation({
    mutationFn: (p: NonNullable<typeof preview>) =>
      sendAnnouncement(messId, { ...p.spec, confirmAllStudents: allConfirmed, digest: p.data.digest, requestId: p.requestId, shortageReportId: params.get("report") }),
    onSuccess: (a) => {
      setConfirming(false);
      setPreview(null);
      setMessage("");
      toast.show("success", `${a.targetCount} message(s) queued.`);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: historyKey }),
  });

  // The real closure, through the same service as the Closures page: planned while it can be, else an emergency.
  const close = useMutation({
    mutationFn: async (s: PreviewAnnouncementRequest) => {
      const body = { date: s.date!, wholeDay: false, mealTypeIds: [s.mealTypeId!], reason: s.message.slice(0, 300) };
      try {
        return await createClosure(messId, { ...body, kind: "HOLIDAY" });
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== "CLOSURE_TOO_LATE") throw err;
        return createClosure(messId, { ...body, kind: "EMERGENCY" });
      }
    },
    onSuccess: (_r, s) => {
      setClosing(false);
      toast.show("success", "The meal is closed. Students have not been told yet.");
      check.mutate(s);
    },
  });

  if (!allowed) return <Alert tone="info">Your role cannot send notifications.</Alert>;

  const sending = preview ? preview.data.counts.SEND + (preview.spec.includeReview ? preview.data.counts.REVIEW : 0) : 0;

  return (
    <div className="space-y-5">
      <PageHeader title="Notify students" description="Send a WhatsApp notification about a meal, or a general announcement." />

      <form
        className="space-y-4 rounded-xl border border-line bg-white p-4 shadow-card"
        onSubmit={(e) => {
          e.preventDefault();
          check.mutate(spec);
        }}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={labelClass}>
            Type
            <select className={inputClass} value={kind} onChange={(e) => edit(setKind)(e.target.value as AnnouncementKind)}>
              {Object.entries(KINDS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {general ? null : (
            <>
              <label className={labelClass}>
                Date
                <DateInput className={inputClass} value={date} onChange={(e) => edit(setDate)(e.target.value)} />
              </label>
              <label className={labelClass}>
                Meal
                <select className={inputClass} value={mealTypeId} onChange={(e) => edit(setMealTypeId)(e.target.value)}>
                  <option value="">Choose a meal</option>
                  {meals.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
        <label className={labelClass}>
          Message
          <textarea className={textareaClass} rows={3} maxLength={MAX_ANNOUNCEMENT_LENGTH} value={message} onChange={(e) => edit(setMessage)(e.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={includeReview} onChange={(e) => edit(setIncludeReview)(e.target.checked)} />
          Also send to students listed under “Needs review”
        </label>
        {check.error ? <Alert tone="error">{describeError(check.error).message}</Alert> : null}
        <Button type="submit" variant="primary" loading={check.isPending} disabled={!complete}>
          Preview recipients
        </Button>
      </form>

      {preview ? (
        <section aria-label="Recipient preview" className="space-y-3 rounded-xl border border-line bg-white p-4 shadow-card">
          <p className="font-medium text-charcoal">{`${sending} of ${preview.data.activeStudents} active students will receive this.`}</p>
          <p className="rounded-lg bg-canvas p-3 text-sm text-charcoal">{preview.data.messageText}</p>
          {preview.data.warnings.map((w) => (
            <Alert key={w} tone="warning">
              {w}
            </Alert>
          ))}
          {preview.spec.kind === "MEAL_CANCELLED" ? (
            preview.data.mealClosed ? (
              <Alert tone="success">This meal is closed. This message only tells students.</Alert>
            ) : (
              <Button variant="danger" onClick={() => setClosing(true)}>
                Close this meal
              </Button>
            )
          ) : null}
          {!preview.data.plansConfigured && preview.spec.kind !== "GENERAL" ? (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={allConfirmed} onChange={(e) => setAllConfirmed(e.target.checked)} />
              {`Meal plans are not set up. Send to every active student (${sending}).`}
            </label>
          ) : null}
          {!preview.data.deliveryEnabled ? <Alert tone="warning">WhatsApp is not connected. The messages will wait and nothing is sent yet.</Alert> : null}
          <ul className="space-y-1">
            {RECIPIENT_GROUPS.filter((g) => preview.data.counts[g] > 0).map((g) => (
              <li key={g}>
                <details open={g === "REVIEW"}>
                  <summary className="cursor-pointer text-sm text-slate-700">{`${GROUPS[g]}: ${preview.data.counts[g]}`}</summary>
                  {EXPLAIN[g] ? <p className="ml-4 text-sm text-slate-600">{EXPLAIN[g]}</p> : null}
                  <p className="ml-4 text-sm text-slate-500">
                    {preview.data.students
                      .filter((s) => s.group === g)
                      .map((s) => s.studentName)
                      .join(", ")}
                  </p>
                </details>
              </li>
            ))}
          </ul>
          <Button variant="primary" disabled={sending === 0 || (!preview.data.plansConfigured && preview.spec.kind !== "GENERAL" && !allConfirmed)} onClick={() => setConfirming(true)}>
            {`Send to ${sending}`}
          </Button>
        </section>
      ) : null}

      {confirming && preview ? (
        <ConfirmDialog
          title={`Send to ${sending} student(s)?`}
          confirmLabel="Send"
          pending={send.isPending}
          error={send.error}
          onCancel={() => {
            setConfirming(false);
            // A stale list must be looked at again before anything can be sent.
            if (send.error) setPreview(null);
            send.reset();
          }}
          onConfirm={() => send.mutate(preview)}
        >
          <p>{preview.data.messageText}</p>
          <p>This cannot be undone. Students who have not written to the mess in the last 24 hours only receive it if an approved WhatsApp template is set up.</p>
          {preview.spec.kind === "MEAL_CANCELLED" && !preview.data.mealClosed ? <Alert tone="warning">The meal is not closed. Students can still collect it.</Alert> : null}
        </ConfirmDialog>
      ) : null}

      {closing && preview ? (
        <ConfirmDialog
          title="Close this meal?"
          confirmLabel="Close meal"
          tone="danger"
          pending={close.isPending}
          error={close.error}
          onCancel={() => {
            setClosing(false);
            close.reset();
          }}
          onConfirm={() => close.mutate(preview.spec)}
        >
          <p>Nobody can collect this meal after it is closed. Collections already recorded stay as they are. Your message is used as the reason.</p>
          <p>While the menu is still open this is a planned closure, credited as your billing policy says. After it locks it is an emergency closure with no closure credit.</p>
        </ConfirmDialog>
      ) : null}

      <section aria-label="Sent notifications" className="space-y-3">
        <h2 className="text-lg font-semibold text-charcoal">Sent</h2>
        {history.isError ? <Alert tone="error">{describeError(history.error).message}</Alert> : null}
        {history.data && history.data.items.length === 0 ? <p className="text-sm text-slate-600">Nothing has been sent yet.</p> : null}
        <ul className="space-y-3">
          {history.data?.items.map((a) => (
            <li key={a.id} className="rounded-xl border border-line bg-white p-4 shadow-card">
              <p className="font-medium text-charcoal">{`${KINDS[a.kind]}${a.mealName && a.date ? ` · ${a.mealName}, ${formatDay(a.date)}` : ""}`}</p>
              <p className="mt-1 text-sm text-slate-700">{a.message}</p>
              <p className="mt-1 text-sm text-slate-500">{`${a.targetCount} of ${a.activeStudents} students · by ${a.sentByName}`}</p>
              <ul aria-label="Delivery" className="mt-2 flex flex-wrap gap-2">
                {WHATSAPP_MESSAGE_STATUSES.filter((s) => a.deliveries[s] > 0).map((s) => (
                  <li key={s}>
                    <Badge tone={STATUS[s].tone}>{`${STATUS[s].label}: ${a.deliveries[s]}`}</Badge>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
