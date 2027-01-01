import {
  ADJUSTMENT_REQUEST_CHANNELS,
  MEAL_ADJUSTMENT_KINDS,
  recordMealAdjustmentRequestSchema,
  type AdjustmentRequestChannel,
  type BillingItemView,
  type MealAdjustmentKind,
  type MealAdjustmentView,
} from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { ApiError } from "../../lib/api-client";
import * as billingApi from "./billing.api";
import { useBillingMutation } from "./billing.queries";
import { formatPaise } from "./money";
import { ADJUSTMENT_LABEL, ADJUSTMENT_RULE, FormDialog, Select, TextArea, TextInput, formatDay, formatInstantIn } from "./ui";

const CHANNEL_LABEL: Record<AdjustmentRequestChannel, string> = {
  IN_PERSON: "In person",
  PHONE: "Phone call",
  WHATSAPP_MESSAGE: "WhatsApp message",
  MESSWALA_INITIATED: "Messwala's own entry",
  STUDENT_PAGE: "Student's own page",
};

const firstIssue = (r: { success: boolean; error?: { issues: Array<{ message: string; path: PropertyKey[] }> } }, field: string) =>
  r.success ? null : (r.error?.issues.find((i) => i.path[0] === field)?.message ?? null);

/**
 * Records one meal adjustment. The cutoff and the timeliness are decided by the SERVER (database clock): this form
 * only collects the request. If the server says the cutoff has passed, the form asks for an override reason and the
 * messwala submits again.
 */
export function RecordAdjustmentDialog({
  messId,
  students,
  fixedStudent,
  mealOptions,
  items,
  businessDate,
  onClose,
  onDone,
}: {
  messId: string;
  students: Array<{ value: string; label: string }>;
  fixedStudent?: { id: string; name: string };
  mealOptions: Array<{ value: string; label: string }>;
  items: BillingItemView[];
  businessDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [memberId, setMemberId] = useState(fixedStudent?.id ?? students[0]?.value ?? "");
  const [kind, setKind] = useState<MealAdjustmentKind>("SKIP");
  const [date, setDate] = useState(businessDate);
  const [mealTypeId, setMealTypeId] = useState(mealOptions[0]?.value ?? "");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [requestedVia, setRequestedVia] = useState<AdjustmentRequestChannel>("IN_PERSON");
  const [overrideReason, setOverrideReason] = useState("");
  const [needsOverride, setNeedsOverride] = useState(false);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const save = useBillingMutation(messId, (body: Parameters<typeof billingApi.recordMealAdjustment>[1]) => billingApi.recordMealAdjustment(messId, body));

  const wantsPortion = kind === "EXTRA_ITEM" || kind === "ITEM_REDUCTION";
  const usable = items.filter(
    (i) => !i.archivedAt && (wantsPortion ? i.kind === "PORTION" : i.kind === "MEAL") && i.currentVersion.mealTypes.some((t) => t.mealTypeId === mealTypeId) && (kind !== "ITEM_REDUCTION" || i.currentVersion.reductionCreditPaise !== null),
  );
  const item = usable.find((i) => i.id === itemId) ?? usable[0];
  const unit = !item ? null : kind === "ITEM_REDUCTION" ? item.currentVersion.reductionCreditPaise : item.currentVersion.unitPricePaise;
  const qtyFixed = kind === "SKIP" || kind === "EXTRA_MEAL";

  function submit() {
    const r = recordMealAdjustmentRequestSchema.safeParse({
      memberId,
      kind,
      date,
      mealTypeId,
      itemId: kind === "SKIP" ? null : (item?.id ?? null),
      quantity: qtyFixed ? 1 : Number(quantity),
      requestedVia,
      requestedAt: null,
      overrideReason: needsOverride ? overrideReason : null,
    });
    setErrors({
      date: firstIssue(r, "date"),
      quantity: firstIssue(r, "quantity"),
      item: kind !== "SKIP" && !item ? "No active item fits this kind and meal" : firstIssue(r, "itemId"),
      overrideReason: needsOverride && !overrideReason.trim() ? "Give the reason for recording this after the cutoff" : firstIssue(r, "overrideReason"),
    });
    if (!r.success || (kind !== "SKIP" && !item) || (needsOverride && !overrideReason.trim())) return;
    save.mutate(r.data, {
      onSuccess: (view) => onDone(`${ADJUSTMENT_LABEL[view.kind]} recorded (${view.timeliness === "LATE_OVERRIDE" ? "late, with override" : view.timeliness === "AFTER_SERVICE" ? "after service" : "on time"}).`),
      onError: (error) => {
        if (error instanceof ApiError && error.code === "OVERRIDE_REASON_REQUIRED") setNeedsOverride(true);
        if (error instanceof ApiError && error.code === "OVERRIDE_NOT_NEEDED") setNeedsOverride(false);
      },
    });
  }

  const reset = () => setNeedsOverride(false);
  return (
    <FormDialog title="Record a meal adjustment" onClose={onClose} pending={save.isPending} error={save.error} submitLabel={needsOverride ? "Record late, with override" : "Record adjustment"} onSubmit={submit}>
      {fixedStudent ? (
        <p>
          Student: <span className="font-semibold text-charcoal">{fixedStudent.name}</span>
        </p>
      ) : (
        <Select label="Student" value={memberId} onChange={(v) => (setMemberId(v), reset())} options={students} />
      )}
      <Select label="Kind" value={kind} onChange={(v) => (setKind(v as MealAdjustmentKind), setItemId(""), reset())} options={MEAL_ADJUSTMENT_KINDS.map((k) => ({ value: k, label: ADJUSTMENT_LABEL[k] }))} />
      <p className="rounded-md bg-canvas px-3 py-2 text-xs text-slate-700">{ADJUSTMENT_RULE[kind]}</p>
      <TextInput label="Date" type="date" value={date} onChange={(v) => (setDate(v), reset())} error={errors["date"]} />
      <Select label="Meal" value={mealTypeId} onChange={(v) => (setMealTypeId(v), setItemId(""), reset())} options={mealOptions} />
      {kind !== "SKIP" ? (
        <Select
          label="Item"
          value={item?.id ?? ""}
          onChange={setItemId}
          error={errors["item"]}
          options={usable.length === 0 ? [{ value: "", label: "No matching item" }] : usable.map((i) => ({ value: i.id, label: i.name }))}
          hint={unit !== null && unit !== undefined ? `${kind === "ITEM_REDUCTION" ? "Credit" : "Price"} per unit now: ${formatPaise(unit)} (copied when recorded; the server posts the amount at month close).` : null}
        />
      ) : null}
      {!qtyFixed ? <TextInput label={kind === "GUEST_MEAL" ? "Guests" : "Units"} type="number" value={quantity} onChange={setQuantity} error={errors["quantity"]} hint="1–20." /> : null}
      <Select label="Asked by" value={requestedVia} onChange={(v) => setRequestedVia(v as AdjustmentRequestChannel)} options={ADJUSTMENT_REQUEST_CHANNELS.filter((c) => c !== "STUDENT_PAGE").map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))} />
      {needsOverride ? (
        <>
          <Alert tone="warning" title="The cutoff for this meal has passed">
            Recording it now is a late override: it is allowed only while the month&apos;s billing cycle is open, and it is audited.
          </Alert>
          <TextArea label="Override reason (required)" value={overrideReason} onChange={setOverrideReason} error={errors["overrideReason"]} hint="For example: “Student phoned at 9:30, recorded late”." />
        </>
      ) : null}
    </FormDialog>
  );
}

/**
 * Cancels one adjustment. Before the cutoff it simply stops counting. After it an override reason is needed —
 * and an extra item or extra meal cancelled late is STILL CHARGED (approved R3). Guest meals cannot be cancelled.
 */
export function CancelAdjustmentDialog({ messId, adjustment, timeZone, onClose, onDone }: { messId: string; adjustment: MealAdjustmentView; timeZone: string; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [needsOverride, setNeedsOverride] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (body: { reason: string | null; overrideReason: string | null }) => billingApi.cancelMealAdjustment(messId, adjustment.id, body));
  const isOrder = adjustment.kind === "EXTRA_ITEM" || adjustment.kind === "EXTRA_MEAL";
  return (
    <FormDialog
      title={`Cancel this ${ADJUSTMENT_LABEL[adjustment.kind].toLowerCase()}?`}
      tone="danger"
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel={needsOverride ? "Cancel late, with override" : "Cancel adjustment"}
      onSubmit={() => {
        if (needsOverride && overrideReason.trim().length < 3) return setError("Give the reason for cancelling after the cutoff (3–300 characters)");
        save.mutate(
          { reason: reason.trim() || null, overrideReason: needsOverride ? overrideReason.trim() : null },
          {
            onSuccess: (view) => onDone(view.cancellation?.chargeRetained ? "Cancelled late: the charge stays (cancelled after the cutoff)." : "Adjustment cancelled."),
            onError: (err) => {
              if (err instanceof ApiError && err.code === "OVERRIDE_REASON_REQUIRED") setNeedsOverride(true);
            },
          },
        );
      }}
    >
      <p>
        {adjustment.studentName} · {adjustment.mealName} · {formatDay(adjustment.date, "short")}. Cutoff: {formatInstantIn(adjustment.cutoffAt, timeZone)}.
      </p>
      {isOrder ? (
        <Alert tone="warning">Cancelled before the cutoff, it is not charged. Cancelled after the cutoff (with an override reason), it is recorded as cancelled but still charged.</Alert>
      ) : null}
      <TextArea label="Reason (optional)" value={reason} onChange={setReason} />
      {needsOverride ? (
        <TextArea label="Override reason (required)" value={overrideReason} onChange={(v) => (setOverrideReason(v), setError(null))} error={error} hint="For example: “Recorded for the wrong student”." />
      ) : null}
    </FormDialog>
  );
}
