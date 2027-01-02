import { PERMISSIONS, type OpenCyclePreviewResponse, type UncoveredCollectionView } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";
import { ApiError } from "../api/client";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Field, Pill } from "../ui/components";
import { useBillingMutation } from "./billing.queries";
import { FormSheet } from "./form";
import * as api from "./setup.api";
import { ENTRY_LABEL, formatMonth } from "./view";

const BLOCKERS: Record<string, string> = {
  CYCLE_ALREADY_CLOSED: "This month is already closed.",
  PREVIOUS_CYCLE_OPEN: "An earlier month is still open: close it first.",
  NEXT_CYCLE_NOT_OPEN: "Open the next month first (there must always be an open month to post into).",
  CYCLE_NOT_OVER: "The month is not over yet.",
  CYCLE_NOT_SETTLED: "Some meal passes for this month are still valid.",
};

/** Step 1: the server's preview of every fee. Step 2: open exactly what was previewed. */
export function OpenCycle({ messId, month }: { messId: string; month: string }) {
  const { active } = useActiveMess();
  const [data, setData] = useState<OpenCyclePreviewResponse | null>(null);
  const preview = useBillingMutation(messId, () => api.previewOpenCycle(messId, month));
  const open = useBillingMutation(messId, (p: OpenCyclePreviewResponse) => api.openCycle(messId, month, p.previewHash));
  if (!can(active.role, PERMISSIONS.BILLING_MANAGE)) return null;
  const stale = open.error instanceof ApiError && open.error.code === "PREVIEW_STALE";
  const run = () => {
    setData(null);
    open.reset();
    preview.mutate(undefined, { onSuccess: setData });
  };
  return (
    <>
      <Button label={`Open ${formatMonth(month)}`} onPress={run} busy={preview.isPending} />
      {preview.isError ? <Body tone="error">{describeError(preview.error).message}</Body> : null}
      {data ? (
        <FormSheet
          title={`Open ${formatMonth(month)}?`}
          onClose={() => setData(null)}
          pending={open.isPending}
          error={open.error}
          submit={stale ? "Preview again" : "Post fees and open"}
          onSubmit={() => (stale ? run() : open.mutate(data, { onSuccess: () => setData(null) }))}
        >
          <Body>These fees are posted to student accounts when you open the month.</Body>
          {data.fees.length === 0 ? <Body tone="muted">No subscription covers this month: no fee will be posted.</Body> : null}
          {data.fees.map((f) => (
            <Body key={f.subscriptionId} tone="muted">{`${f.studentName} · ${f.planName} · ${f.coveredMeals}/${f.scheduledMeals} meals · ${formatPaise(f.feePaise)}`}</Body>
          ))}
          <Body>{`Total to post: ${formatPaise(data.totalFeesPaise)}`}</Body>
        </FormSheet>
      ) : null}
    </>
  );
}

/** Closing the month, and what does not yet add up. */
export function CycleClose({ messId, cycleId, month, isOpen }: { messId: string; cycleId: string; month: string; isOpen: boolean }) {
  const { active } = useActiveMess();
  const mayManage = can(active.role, PERMISSIONS.BILLING_MANAGE);
  const [dismissing, setDismissing] = useState<UncoveredCollectionView | null>(null);
  const [reason, setReason] = useState("");
  const rec = useQuery({ queryKey: ["mess", messId, "billing", "reconciliation", cycleId], queryFn: ({ signal }) => api.getReconciliation(messId, cycleId, signal) });
  const preview = useQuery({ queryKey: ["mess", messId, "billing", "close-preview", cycleId], queryFn: () => api.previewCloseCycle(messId, cycleId), enabled: mayManage && isOpen });
  const close = useBillingMutation(messId, () => api.closeCycle(messId, cycleId));
  const retry = useBillingMutation(messId, () => api.retryOutbox(messId));
  const dismiss = useBillingMutation(messId, () => api.dismissUncovered(messId, cycleId, dismissing!.collectionId, reason.trim()));
  const blockers = preview.data?.blockers ?? [];
  const r = rec.data;

  return (
    <>
      {isOpen && mayManage ? (
        <Card title="Close this month">
          {preview.isError ? <Body tone="error">{describeError(preview.error).message}</Body> : null}
          {preview.data ? (
            <>
              <Body>{`To post: charges ${formatPaise(preview.data.toPost.chargesPaise)}, credits ${formatPaise(preview.data.toPost.creditsPaise)}, ${preview.data.toPost.count} entries`}</Body>
              {blockers.map((b) => (
                <Body key={b} tone="error">{BLOCKERS[b] ?? b}</Body>
              ))}
              <Button
                label={`Close ${formatMonth(month)}`}
                variant="danger"
                busy={close.isPending}
                disabled={blockers.length > 0}
                onPress={() => Alert.alert(`Close ${formatMonth(month)}?`, "Pending charges and credits are posted and the statements are frozen. This cannot be undone.", [{ text: "Cancel", style: "cancel" }, { text: "Close month", style: "destructive", onPress: () => close.mutate(undefined) }])}
              />
            </>
          ) : null}
          {close.isError ? <Body tone="error">{describeError(close.error).message}</Body> : null}
        </Card>
      ) : null}

      <Card title="Reconciliation">
        {rec.isError ? <Body tone="error">{describeError(rec.error).message}</Body> : null}
        {r?.byType ? (
          <>
            <Pill text={r.balanced ? "Balanced" : "Not balanced"} tone={r.balanced ? "success" : "danger"} />
            <Body>{`Opening ${formatPaise(r.openingTotalPaise)} + posted ${formatPaise(r.postedTotalPaise)} = closing ${formatPaise(r.closingTotalPaise)}`}</Body>
            {r.byType.map((t) => (
              <Body key={t.type} tone="muted">{`${ENTRY_LABEL[t.type as keyof typeof ENTRY_LABEL] ?? t.type} (${t.count}): ${formatPaise(t.amountPaise)}`}</Body>
            ))}
            {r.uncoveredPolicy === "FLAG" && r.uncoveredCollections.length > 0 ? <Body>{`Collections no plan covers: ${r.openUncoveredCount} to review`}</Body> : null}
            {r.uncoveredCollections.map((u) => (
              <Card key={u.collectionId} label={u.studentName}>
                <Body>{`${u.studentName} · ${u.mealName} · ${formatDay(u.date)}`}</Body>
                {u.dismissal ? <Body tone="muted">{`Dismissed: ${u.dismissal.reason}`}</Body> : mayManage ? <Button label="Dismiss" variant="secondary" onPress={() => (setReason(""), dismiss.reset(), setDismissing(u))} /> : null}
              </Card>
            ))}
            {r.pendingEvents.length > 0 ? (
              <>
                <Body>{`${r.pendingEvents.length} late meal event(s) waiting`}</Body>
                {mayManage ? <Button label="Retry now" variant="secondary" busy={retry.isPending} onPress={() => retry.mutate(undefined)} /> : null}
                {retry.isError ? <Body tone="error">{describeError(retry.error).message}</Body> : null}
              </>
            ) : null}
          </>
        ) : null}
      </Card>

      {dismissing ? (
        <FormSheet title="Dismiss this collection?" onClose={() => setDismissing(null)} pending={dismiss.isPending} error={dismiss.error} submit="Confirm dismiss" disabled={reason.trim().length < 3} onSubmit={() => dismiss.mutate(undefined, { onSuccess: () => setDismissing(null) })}>
          <Body>Use this when no charge is due. To charge it, correct the balance on the student's account.</Body>
          <Field label="Reason" value={reason} onChangeText={setReason} />
        </FormSheet>
      ) : null}
    </>
  );
}
