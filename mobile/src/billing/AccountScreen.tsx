import { AccountManage } from "./Subscriptions";
import { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { PERMISSIONS } from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { can } from "../auth/gate";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Pill } from "../ui/components";
import { colors } from "../ui/theme";
import { useAccount, useTodayPayments } from "./billing.queries";
import { EntryRow, ErrorCard, p, refreshControl } from "./parts";
import { QrSheet } from "./QrSheet";
import { RecordPaymentSheet } from "./RecordPaymentSheet";
import { ReverseSheet } from "./ReverseSheet";
import { BALANCE, balanceKind, METHOD_LABEL } from "./view";

type Open = { kind: "pay" } | { kind: "qr" } | { kind: "reverse"; entryId: string; amountPaise: number } | null;

export default function AccountScreen() {
  const { memberId = "" } = useLocalSearchParams<{ memberId: string }>();
  const { active } = useActiveMess();
  const messId = active.messId;
  const account = useAccount(messId, memberId);
  const today = useTodayPayments(messId);
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mayRecord = can(active.role, PERMISSIONS.PAYMENTS_RECORD);
  const d = account.data;
  const notFound = account.error instanceof ApiError && account.error.status === 404;
  const done = (message: string) => {
    setOpen(null);
    setNotice(message);
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={refreshControl(account.isRefetching, () => void account.refetch())}>
      {account.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {notFound ? (
        <Card title="Student not found">
          <Body tone="muted">This student is not in {active.messName}.</Body>
        </Card>
      ) : account.isError && !d ? (
        <ErrorCard title="Could not load this account" error={account.error} onRetry={() => void account.refetch()} />
      ) : null}
      {account.isError && d ? <Text style={s.stale}>Could not refresh — showing the last update.</Text> : null}
      {notice ? (
        <View style={s.notice} accessibilityLiveRegion="polite">
          <Text style={s.noticeText}>{notice}</Text>
        </View>
      ) : null}

      {d ? (
        <>
          <View style={{ gap: 6 }}>
            <Text style={s.name}>{d.account.studentName}</Text>
            {d.account.memberStatus !== "ACTIVE" ? <Text style={p.muted}>{d.account.memberStatus === "INACTIVE" ? "Deactivated student" : "Wrong-number record"}</Text> : null}
          </View>

          <Card title="Balance">
            {(() => {
              const kind = balanceKind(d.account.balancePaise);
              return (
                <View style={s.balance}>
                  <Text style={[s.balanceValue, { color: kind === "due" ? colors.danger : kind === "credit" ? colors.success600 : colors.charcoal }]}>{formatPaise(kind === "due" ? d.duePaise : kind === "credit" ? d.creditPaise : 0)}</Text>
                  <Pill text={BALANCE[kind].label} tone={BALANCE[kind].tone} />
                </View>
              );
            })()}
            {mayRecord ? (
              <Button label="Record payment" onPress={() => (setNotice(null), setOpen({ kind: "pay" }))} />
            ) : null}
            <Button label="Show UPI QR" variant="secondary" onPress={() => setOpen({ kind: "qr" })} />
          </Card>

          <AccountManage messId={messId} account={d} onDone={done} />

          <Card title="Payments">
            {d.payments.length === 0 ? (
              <Text style={p.muted}>No payments recorded.</Text>
            ) : (
              d.payments.map((pay) => (
                <View key={pay.id} style={s.payment}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={[p.value, pay.reversed && { textDecorationLine: "line-through", color: colors.muted }]}>{formatPaise(pay.amountPaise)}</Text>
                    {pay.reversed ? <Pill text="Reversed" tone="neutral" /> : pay.possibleDuplicateOf ? <Pill text="Possible duplicate" tone="warning" /> : null}
                  </View>
                  <Text style={p.muted}>{`${METHOD_LABEL[pay.method]} · ${formatDay(pay.receivedOn)}${pay.reference ? ` · ${pay.reference}` : ""}`}</Text>
                  {pay.refundedPaise > 0 ? <Text style={p.muted}>{`${formatPaise(pay.refundedPaise)} refunded`}</Text> : null}
                  {mayRecord && !pay.reversed ? <Button label={`Reverse ${formatPaise(pay.amountPaise)} payment`} variant="secondary" onPress={() => (setNotice(null), setOpen({ kind: "reverse", entryId: pay.entryId, amountPaise: pay.amountPaise }))} /> : null}
                </View>
              ))
            )}
          </Card>

          <Card title="Charge history">
            {d.entries.length === 0 ? <Text style={p.muted}>Nothing on this account yet.</Text> : [...d.entries].reverse().map((e) => <EntryRow key={e.id} entry={e} />)}
          </Card>
        </>
      ) : null}

      {open?.kind === "pay" && d ? <RecordPaymentSheet messId={messId} memberId={memberId} studentName={d.account.studentName} businessDate={today.data?.businessDate} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "reverse" ? <ReverseSheet messId={messId} entryId={open.entryId} amountPaise={open.amountPaise} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "qr" ? <QrSheet messId={messId} memberId={memberId} studentName={d?.account.studentName ?? "This student"} duePaise={d?.duePaise ?? 0} creditPaise={d?.creditPaise ?? 0} onClose={() => setOpen(null)} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: 16, gap: 12, paddingBottom: 28 },
  name: { fontSize: 22, fontWeight: "700", color: colors.charcoal },
  balance: { flexDirection: "row", alignItems: "center", gap: 10 },
  balanceValue: { fontSize: 34, lineHeight: 40, fontWeight: "700", fontVariant: ["tabular-nums"] },
  payment: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10, gap: 4 },
  notice: { backgroundColor: "#e4f3ec", borderRadius: 14, padding: 14 },
  noticeText: { color: colors.success600, fontWeight: "600" },
  stale: { fontSize: 12, color: colors.warning700 },
});
