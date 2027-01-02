import { ADJUSTMENT_REQUEST_CHANNELS, MEAL_ADJUSTMENT_KINDS, PERMISSIONS, recordMealAdjustmentRequestSchema, type AdjustmentRequestChannel, type MealAdjustmentKind, type MealAdjustmentView } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../api/client";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { localDate } from "../lib/id";
import { useActiveMess } from "../mess/ActiveMess";
import { listMealTypes } from "../notify/notify.api";
import { Body, Button, Card, Chip, EmptyState, Field, MessChips, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { listAccounts } from "./billing.api";
import { useBillingMutation } from "./billing.queries";
import { Choice, FormSheet, useProblem } from "./form";
import * as api from "./setup.api";

const LABEL: Record<MealAdjustmentKind, string> = { SKIP: "Skip", EXTRA_ITEM: "Extra item", ITEM_REDUCTION: "Item reduction", EXTRA_MEAL: "Extra meal", GUEST_MEAL: "Guest meal" };
const RULE: Record<MealAdjustmentKind, string> = {
  SKIP: "Credits part of the meal's plan rate at month close, only if the meal is not collected. Record it before the cutoff.",
  EXTRA_ITEM: "Charged unless cancelled before the cutoff, even if the meal is not collected.",
  ITEM_REDUCTION: "Credited only if the meal is collected.",
  EXTRA_MEAL: "For a meal outside the plan. Charged unless cancelled before the cutoff.",
  GUEST_MEAL: "Recorded after the meal is served. Always charged; cannot be cancelled.",
};
const CHANNEL: Record<AdjustmentRequestChannel, string> = { IN_PERSON: "In person", PHONE: "Phone call", WHATSAPP_MESSAGE: "WhatsApp message", MESSWALA_INITIATED: "My own entry" };

const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);

export default function AdjustmentsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const messId = active.messId;
  const mayManage = can(active.role, PERMISSIONS.BILLING_MANAGE);
  const [month, setMonth] = useState(localDate().slice(0, 7));
  const [recording, setRecording] = useState(false);
  const [cancelling, setCancelling] = useState<MealAdjustmentView | null>(null);
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const list = useQuery({ queryKey: ["mess", messId, "billing", "meal-adjustments", month], queryFn: ({ signal }) => api.listMealAdjustments(messId, `${month}-01`, monthEnd(month), signal), enabled: valid });
  return (
    <Page>
      <MessChips messes={messes} activeId={messId} onPick={setActiveId} />
      {mayManage ? <Button label="Record adjustment" onPress={() => setRecording(true)} /> : null}
      <Field label="Month" hint="YYYY-MM" value={month} onChangeText={setMonth} />
      {valid && list.isPending ? <Splash /> : null}
      {list.isError ? <Body tone="error">{describeError(list.error).message}</Body> : null}
      {list.data && list.data.items.length === 0 ? <EmptyState text="No meal adjustments in this month." /> : null}
      {list.data?.items.map((a) => (
        <Card key={a.id} title={`${a.studentName} · ${LABEL[a.kind]}`}>
          <Body tone="muted">{`${a.mealName} · ${formatDay(a.date)}${a.itemName ? ` · ${a.quantity} × ${a.itemName}${a.unitPricePaise !== null ? ` at ${formatPaise(a.unitPricePaise)}` : ""}` : ""}`}</Body>
          {a.cancellation ? <Body tone="muted">{a.cancellation.chargeRetained ? "Cancelled late: still charged" : "Cancelled"}</Body> : null}
          {mayManage && !a.cancellation && a.kind !== "GUEST_MEAL" ? <Button label="Cancel adjustment" variant="secondary" onPress={() => setCancelling(a)} /> : null}
        </Card>
      ))}
      {recording ? <RecordSheet messId={messId} onClose={() => setRecording(false)} /> : null}
      {cancelling ? <CancelSheet messId={messId} adjustment={cancelling} onClose={() => setCancelling(null)} /> : null}
    </Page>
  );
}

/** The SERVER decides the cutoff. If it has passed, the form asks for a reason and the owner saves again. */
function RecordSheet({ messId, onClose }: { messId: string; onClose: () => void }) {
  const clock = useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listMealTypes(messId, signal) });
  const accounts = useQuery({ queryKey: ["mess", messId, "billing", "accounts", "all"], queryFn: ({ signal }) => listAccounts(messId, "all", signal) });
  const items = useQuery({ queryKey: ["mess", messId, "billing", "items", false], queryFn: ({ signal }) => api.listItems(messId, "exclude", signal) });
  const [search, setSearch] = useState("");
  const [memberId, setMemberId] = useState("");
  const [kind, setKind] = useState<MealAdjustmentKind>("SKIP");
  const [date, setDate] = useState("");
  const [mealTypeId, setMealTypeId] = useState("");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [via, setVia] = useState<AdjustmentRequestChannel>("IN_PERSON");
  const [override, setOverride] = useState("");
  const [needsOverride, setNeedsOverride] = useState(false);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, (body: Parameters<typeof api.recordMealAdjustment>[1]) => api.recordMealAdjustment(messId, body));

  const day = date || clock.data?.businessDate || localDate();
  const portion = kind === "EXTRA_ITEM" || kind === "ITEM_REDUCTION";
  const usable = (items.data?.items ?? []).filter(
    (i) => !i.archivedAt && i.kind === (portion ? "PORTION" : "MEAL") && i.currentVersion.mealTypes.some((t) => t.mealTypeId === mealTypeId) && (kind !== "ITEM_REDUCTION" || i.currentVersion.reductionCreditPaise !== null),
  );
  const item = usable.find((i) => i.id === itemId) ?? usable[0];
  const fixed = kind === "SKIP" || kind === "EXTRA_MEAL";
  const students = (accounts.data?.accounts ?? []).filter((a) => a.memberStatus !== "WRONG_NUMBER" && (a.memberId === memberId || a.studentName.toLowerCase().includes(search.trim().toLowerCase()))).slice(0, 12);
  const reset = () => setNeedsOverride(false);

  function submit() {
    const r = recordMealAdjustmentRequestSchema.safeParse({ memberId, kind, date: day.trim(), mealTypeId, itemId: kind === "SKIP" ? null : (item?.id ?? null), quantity: fixed ? 1 : Number(quantity), requestedVia: via, requestedAt: null, overrideReason: needsOverride ? override : null });
    const wrong = !memberId ? "Choose a student" : !mealTypeId ? "Choose a meal" : kind !== "SKIP" && !item ? "No active item fits this kind and meal" : needsOverride && !override.trim() ? "Give the reason for recording this after the cutoff" : r.success ? null : (r.error.issues[0]?.message ?? "Check the values");
    setProblem(wrong);
    if (wrong || !r.success) return;
    save.mutate(r.data, {
      onSuccess: onClose,
      onError: (error) => {
        if (error instanceof ApiError && error.code === "OVERRIDE_REASON_REQUIRED") setNeedsOverride(true);
        if (error instanceof ApiError && error.code === "OVERRIDE_NOT_NEEDED") setNeedsOverride(false);
      },
    });
  }

  return (
    <FormSheet title="Record a meal adjustment" onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit={needsOverride ? "Record late, with override" : "Save adjustment"} onSubmit={submit}>
      <Field label="Find student" value={search} onChangeText={setSearch} />
      <Choice label="Student" value={memberId} onChange={(v) => (setMemberId(v), reset())} options={students.map((a) => ({ value: a.memberId, label: a.studentName }))} />
      <Choice label="Kind" value={kind} onChange={(v) => (setKind(v), setItemId(""), reset())} options={MEAL_ADJUSTMENT_KINDS.map((k) => ({ value: k, label: LABEL[k] }))} />
      <Body tone="muted">{RULE[kind]}</Body>
      <Field label="Date" hint="YYYY-MM-DD" value={day} onChangeText={(v) => (setDate(v), reset())} />
      <Choice label="Meal" value={mealTypeId} onChange={(v) => (setMealTypeId(v), setItemId(""), reset())} options={(clock.data?.items ?? []).filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name }))} />
      {kind !== "SKIP" ? <Choice label="Item" value={item?.id ?? ""} onChange={setItemId} options={usable.map((i) => ({ value: i.id, label: i.name }))} /> : null}
      {!fixed ? <Field label={kind === "GUEST_MEAL" ? "Guests" : "Units"} keyboardType="number-pad" value={quantity} onChangeText={setQuantity} /> : null}
      <Choice label="Asked by" value={via} onChange={setVia} options={ADJUSTMENT_REQUEST_CHANNELS.map((c) => ({ value: c, label: CHANNEL[c] }))} />
      {needsOverride ? (
        <>
          <Body tone="error">The cutoff for this meal has passed. Recording it now is a late override and is audited.</Body>
          <Field label="Override reason" value={override} onChangeText={setOverride} />
        </>
      ) : null}
    </FormSheet>
  );
}

function CancelSheet({ messId, adjustment, onClose }: { messId: string; adjustment: MealAdjustmentView; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [override, setOverride] = useState("");
  const [needsOverride, setNeedsOverride] = useState(false);
  const [problem, setProblem] = useProblem();
  const save = useBillingMutation(messId, () => api.cancelMealAdjustment(messId, adjustment.id, { reason: reason.trim() || null, overrideReason: needsOverride ? override.trim() : null }));
  const order = adjustment.kind === "EXTRA_ITEM" || adjustment.kind === "EXTRA_MEAL";
  function submit() {
    if (needsOverride && override.trim().length < 3) return setProblem("Give the reason for cancelling after the cutoff");
    setProblem(null);
    save.mutate(undefined, { onSuccess: onClose, onError: (e) => e instanceof ApiError && e.code === "OVERRIDE_REASON_REQUIRED" && setNeedsOverride(true) });
  }
  return (
    <FormSheet title={`Cancel this ${LABEL[adjustment.kind].toLowerCase()}?`} danger onClose={onClose} pending={save.isPending} error={save.error} problem={problem} submit={needsOverride ? "Cancel late, with override" : "Confirm cancel"} onSubmit={submit}>
      <Body>{`${adjustment.studentName} · ${adjustment.mealName} · ${formatDay(adjustment.date)}`}</Body>
      {order ? <Body tone="muted">Cancelled after the cutoff, it is still charged.</Body> : null}
      <Field label="Reason (optional)" value={reason} onChangeText={setReason} />
      {needsOverride ? <Field label="Override reason" value={override} onChangeText={setOverride} /> : null}
    </FormSheet>
  );
}
