import { PERMISSIONS, type FeeReminderBlock, type FeeReminderDelivery, type FeeReminderItem, type FeeReminderStatus } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshControl } from "react-native";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise, formatPhone } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, MessChips, Pill, Sheet, Splash, StatTile } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import { feeReminderStatus, listFeeReminders, sendFeeReminders } from "./fees.api";

const STATUS: Record<FeeReminderStatus, string> = { UNPAID: "Unpaid", PARTIALLY_PAID: "Partly paid", OVERDUE: "Overdue" };
const DELIVERY: Record<FeeReminderDelivery, string> = { QUEUED: "Waiting to send", SENDING: "Sending", SENT: "Sent", DELIVERED: "Delivered", READ: "Read", FAILED: "Failed", UNSUPPORTED: "Not sent" };
const BLOCK: Record<FeeReminderBlock, string> = { NOT_CONNECTED: "WhatsApp is not connected", NO_PHONE: "No phone number", NO_CONSENT: "Has not messaged the mess yet", OPTED_OUT: "Opted out", INACTIVE: "Not an active student" };
const OUTCOME = { QUEUED: "Waiting to send", ALREADY_SENT_TODAY: "Already reminded today", NOT_DUE: "Nothing owed", UNSUPPORTED: "Not sent" } as const;
const FINAL: FeeReminderDelivery[] = ["DELIVERED", "READ", "FAILED", "UNSUPPORTED"];

export default function FeesScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  return <Fees key={active.messId} messId={active.messId} mayManage={can(active.role, PERMISSIONS.BILLING_MANAGE)} chips={<MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />} />;
}

function Fees({ messId, mayManage, chips }: { messId: string; mayManage: boolean; chips: React.ReactNode }) {
  const [status, setStatus] = useState<FeeReminderStatus | undefined>();
  const [chosen, setChosen] = useState<{ items: FeeReminderItem[]; bulk: boolean } | null>(null);
  const fees = useQuery({ queryKey: ["mess", messId, "fee-reminders", status ?? "all"], queryFn: ({ signal }) => listFeeReminders(messId, status ? { status } : {}, signal) });
  const data = fees.data;

  if (fees.isPending) return <Splash />;
  if (!data) {
    const e = describeError(fees.error);
    return <ErrorState title="Could not load fees" message={e.message} requestId={e.requestId} onRetry={() => void fees.refetch()} />;
  }

  return (
    <Page refreshControl={<RefreshControl refreshing={fees.isRefetching} onRefresh={() => void fees.refetch()} colors={[colors.brand600]} />}>
      {chips}
      <ChipRow>
        <Chip label="All pending" on={!status} onPress={() => setStatus(undefined)} />
        {(Object.keys(STATUS) as FeeReminderStatus[]).map((s) => (
          <Chip key={s} label={STATUS[s]} on={status === s} onPress={() => setStatus(s)} />
        ))}
      </ChipRow>
      <ChipRow>
        <StatTile label="Students" value={String(data.totals.students)} />
        <StatTile label="To collect" value={formatPaise(data.totals.outstandingPaise)} />
        <StatTile label="Overdue" value={String(data.totals.overdueStudents)} />
      </ChipRow>
      {!data.whatsapp.connected ? <Body tone="error">WhatsApp is not connected, so reminders cannot be sent.</Body> : !data.whatsapp.templateConfigured ? <Body tone="muted">No approved reminder template: only students who wrote in the last 24 hours receive a reminder.</Body> : null}
      {mayManage ? <Button label="Remind everyone" disabled={data.totals.sendable === 0} onPress={() => setChosen({ items: data.items.filter((i) => i.canSend), bulk: true })} /> : null}
      {data.items.length === 0 ? <EmptyState text="No one has a pending fee." /> : null}
      {data.items.map((i) => (
        <Card key={i.memberId} title={i.studentName || "No name"}>
          <Pill text={STATUS[i.status]} tone={i.status === "PARTIALLY_PAID" ? "warning" : "danger"} />
          <Body>{`Outstanding ${formatPaise(i.outstandingPaise)}`}</Body>
          <Body tone="muted">{`${i.phone ? formatPhone(i.phone) : "No number"} · paid this month ${formatPaise(i.paidPaise)}${i.lastPaymentDate ? ` · last paid ${formatDay(i.lastPaymentDate)}` : ""}`}</Body>
          {i.carriedOverPaise > 0 ? <Body tone="muted">{`From earlier months ${formatPaise(i.carriedOverPaise)}`}</Body> : null}
          {i.lastReminder ? <Body tone="muted">{`Last reminder: ${DELIVERY[i.lastReminder.status]}`}</Body> : null}
          {mayManage ? <Button label={`Remind ${i.studentName}`} variant="secondary" disabled={!i.canSend} onPress={() => setChosen({ items: [i], bulk: false })} /> : null}
          {!i.canSend && i.blockedBy ? <Body tone="muted">{BLOCK[i.blockedBy]}</Body> : null}
        </Card>
      ))}
      {chosen ? <SendSheet messId={messId} month={data.month} {...chosen} onClose={() => setChosen(null)} /> : null}
    </Page>
  );
}

/** Confirmation (the exact message, or the list), then the real delivery state of each. */
function SendSheet({ messId, month, items, bulk, onClose }: { messId: string; month: string; items: FeeReminderItem[]; bulk: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const send = useMutation({ mutationFn: () => sendFeeReminders(messId, { month, memberIds: items.map((i) => i.memberId) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["mess", messId, "fee-reminders"] }) });
  const results = send.data?.results ?? [];
  const ids = results.map((r) => r.messageId).filter((id): id is string => id !== null);
  const status = useQuery({
    queryKey: ["mess", messId, "fee-reminder-status", ids],
    queryFn: ({ signal }) => feeReminderStatus(messId, ids, signal),
    enabled: ids.length > 0,
    refetchInterval: (q) => (q.state.data?.items.every((i) => FINAL.includes(i.status)) ? false : 4000),
  });
  const total = items.reduce((sum, i) => sum + i.outstandingPaise, 0);

  return (
    <Sheet title={bulk ? "Remind everyone" : "Send a reminder"} onClose={send.isPending ? () => {} : onClose}>
      {!send.data ? (
        <>
          {bulk ? (
            <>
              <Body>{`${items.length} student(s), ${formatPaise(total)} in total.`}</Body>
              {items.map((i) => (
                <Body key={i.memberId} tone="muted">{`${i.studentName} · ${formatPaise(i.outstandingPaise)}`}</Body>
              ))}
            </>
          ) : (
            <>
              <Body tone="muted">{`${items[0]!.studentName} · ${items[0]!.phone ?? ""}`}</Body>
              <Body>{items[0]!.message}</Body>
            </>
          )}
          {send.isError ? <Body tone="error">{describeError(send.error).message}</Body> : null}
          <Button label={items.length === 1 ? "Send reminder" : `Send ${items.length} reminders`} busy={send.isPending} onPress={() => send.mutate()} />
          <Button label="Cancel" variant="secondary" onPress={onClose} disabled={send.isPending} />
        </>
      ) : (
        <>
          <Body>{`${send.data.totals.queued} queued, ${send.data.totals.alreadySent} already sent today, ${send.data.totals.unsupported + send.data.totals.notDue} not sent.`}</Body>
          {results.map((r) => {
            const live = status.data?.items.find((s) => s.messageId === r.messageId);
            return <Body key={r.memberId} tone="muted">{`${r.studentName}: ${live ? DELIVERY[live.status] : OUTCOME[r.outcome]}${r.reason ? ` (${BLOCK[r.reason]})` : ""}`}</Body>;
          })}
          <Button label="Done" onPress={onClose} />
        </>
      )}
    </Sheet>
  );
}
