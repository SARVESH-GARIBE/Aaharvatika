import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { PERMISSIONS, type AccountDetailResponse, type StudentDetailResponse } from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise, formatPhone } from "../lib/format";
import { AddressSheet } from "./AddressSheet";
import { useActiveMess } from "../mess/ActiveMess";
import { Avatar, Body, Button, Card, ErrorState, Pill } from "../ui/components";
import { colors } from "../ui/theme";
import { useSetServiceMode, useStudent, useStudentAccount } from "./students.queries";
import { balanceKind, HISTORY_LABEL, METHOD_LABEL, STATUS } from "./view";

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.fact}>
      <Text style={s.muted}>{label}</Text>
      <Text style={s.factValue}>{value}</Text>
    </View>
  );
}

export function MembershipCard({ student, messName }: { student: StudentDetailResponse; messName: string }) {
  return (
    <Card title="Mess membership">
      <Fact label="Mess" value={messName} />
      <Fact label="Status" value={STATUS[student.status].label} />
      <Fact label="Enrolled" value={formatDay(student.enrolledAt)} />
      {student.deactivatedAt ? <Fact label="Deactivated" value={formatDay(student.deactivatedAt)} /> : null}
      {student.wrongNumberAt ? <Fact label="Marked wrong number" value={formatDay(student.wrongNumberAt)} /> : null}
      {student.replacesStudentId ? <Text style={s.muted}>This record replaces an earlier wrong-number record.</Text> : null}
      {student.replacedByStudentId ? <Text style={s.muted}>This record was replaced by a corrected one.</Text> : null}
    </Card>
  );
}

export function WhatsAppCard({ student }: { student: StudentDetailResponse }) {
  return (
    <Card title="WhatsApp">
      <View style={s.pills}>
        <Pill text={student.whatsappConfirmed ? "Confirmed" : "Not confirmed"} tone={student.whatsappConfirmed ? "success" : "neutral"} />
      </View>
      <Text style={s.muted}>
        {student.whatsappConfirmed && student.whatsappConfirmedAt ? `Confirmed on ${formatDay(student.whatsappConfirmedAt)}.` : "The student has not confirmed this number over WhatsApp yet."}
      </Text>
    </Card>
  );
}

/** How this student eats. The messwala chooses; nothing is picked for a student who has no choice yet. */
export function ServiceModeCard({ student, messId, canManage }: { student: StudentDetailResponse; messId: string; canManage: boolean }) {
  const change = useSetServiceMode(messId, student.id);
  const mode = student.serviceMode;
  const label = mode === "DINE_IN" ? "Dine-in (Kitchen QR)" : mode === "TIFFIN" ? "Tiffin (WhatsApp)" : "Not chosen yet";
  return (
    <Card title="Meal service">
      <View style={s.pills}>
        <Pill text={label} tone={mode ? "success" : "neutral"} />
      </View>
      <Text style={s.muted}>
        {mode === "DINE_IN" ? "Eats at the mess and collects with the Kitchen QR. Never contacted on WhatsApp." : mode === "TIFFIN" ? "Gets tiffin and messages on WhatsApp. Cannot use the Kitchen QR." : "This student was added before meal service was chosen. They cannot use the Kitchen QR until you choose."}
      </Text>
      {canManage ? (
        <>
          {mode !== "DINE_IN" ? <Button label="Set as dine-in" variant="secondary" busy={change.isPending} disabled={student.whatsappConfirmed} onPress={() => change.mutate("DINE_IN")} /> : null}
          {mode !== "TIFFIN" ? <Button label="Set as tiffin" variant="secondary" busy={change.isPending} onPress={() => change.mutate("TIFFIN")} /> : null}
          {student.whatsappConfirmed && mode !== "DINE_IN" ? <Text style={s.muted}>Already confirmed on WhatsApp, so this student can only be tiffin.</Text> : null}
          {change.isError ? <Text style={[s.muted, { color: colors.danger }]}>{describeError(change.error).message}</Text> : null}
        </>
      ) : null}
    </Card>
  );
}

export function BillingCard({ account, onOpen }: { account: AccountDetailResponse; onOpen?: () => void }) {
  const kind = balanceKind(account.account.balancePaise);
  const recent = account.payments.slice(0, 5);
  return (
    <Card title="Billing">
      <View style={s.balance}>
        <Text style={[s.balanceValue, { color: kind === "due" ? colors.danger : kind === "credit" ? colors.success600 : colors.charcoal }]}>
          {kind === "due" ? formatPaise(account.duePaise) : kind === "credit" ? formatPaise(account.creditPaise) : formatPaise(0)}
        </Text>
        <Pill text={kind === "due" ? "Due" : kind === "credit" ? "Credit" : "Settled"} tone={kind === "due" ? "danger" : kind === "credit" ? "success" : "neutral"} />
      </View>
      <Text style={s.small}>Recent payments</Text>
      {recent.length === 0 ? (
        <Text style={s.muted}>No payments recorded.</Text>
      ) : (
        recent.map((p) => (
          <View key={p.id} style={s.payment}>
            <Text style={[s.factValue, p.reversed && { textDecorationLine: "line-through", color: colors.muted }]}>{formatPaise(p.amountPaise)}</Text>
            <Text style={s.muted}>{`${METHOD_LABEL[p.method]} · ${formatDay(p.receivedOn)}${p.reversed ? " · reversed" : ""}`}</Text>
          </View>
        ))
      )}
      {onOpen ? <Button label="Open billing account" variant="secondary" onPress={onOpen} /> : null}
    </Card>
  );
}

export function HistoryCard({ student }: { student: StudentDetailResponse }) {
  return (
    <Card title="History">
      {student.history.map((h, i) => (
        <View key={`${h.at}-${i}`} style={s.payment}>
          <Text style={s.factValue}>{HISTORY_LABEL[h.action]}</Text>
          {h.action === "renamed" && h.newName ? <Text style={s.muted}>{`“${h.previousName ?? ""}” → “${h.newName}”`}</Text> : null}
          <Text style={s.muted}>{`${formatDay(h.at)}${h.by ? ` · ${h.by}` : ""}`}</Text>
        </View>
      ))}
    </Card>
  );
}

function ErrorCard({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  const d = describeError(error);
  return <ErrorState title={title} message={d.message} requestId={d.requestId} onRetry={onRetry} />;
}

export default function StudentDetailScreen() {
  const { studentId = "" } = useLocalSearchParams<{ studentId: string }>();
  const { active } = useActiveMess();
  const router = useRouter();
  const student = useStudent(active.messId, studentId);
  const canManageStudent = can(active.role, PERMISSIONS.STUDENTS_MANAGE);
  const showBilling = can(active.role, PERMISSIONS.BILLING_VIEW);
  const [addrOpen, setAddrOpen] = useState(false);
  const account = useStudentAccount(active.messId, studentId, showBilling && student.isSuccess);
  const refetchAll = () => void Promise.all([student.refetch(), showBilling && student.isSuccess ? account.refetch() : null]);

  const notFound = student.error instanceof ApiError && student.error.status === 404;
  const d = student.data;

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={student.isRefetching || account.isRefetching} onRefresh={refetchAll} colors={[colors.brand600]} />}>
      {student.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {notFound ? (
        <Card title="Student not found">
          <Body tone="muted">This student is not in {active.messName}.</Body>
        </Card>
      ) : student.isError && !d ? (
        <ErrorCard title="Could not load this student" error={student.error} onRetry={() => void student.refetch()} />
      ) : null}
      {d ? (
        <>
          <View style={s.hero}>
            <Avatar name={d.name} size={64} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.name}>{d.name}</Text>
              <Text style={s.muted}>{formatPhone(d.phone)}</Text>
              <View style={s.pills}>
                <Pill text={STATUS[d.status].label} tone={STATUS[d.status].tone} />
              </View>
            </View>
          </View>
          <MembershipCard student={d} messName={active.messName} />
          <WhatsAppCard student={d} />
          {d.status === "ACTIVE" ? <ServiceModeCard student={d} messId={active.messId} canManage={canManageStudent} /> : null}
          {showBilling ? (
            account.isPending ? (
              <ActivityIndicator color={colors.brand600} />
            ) : account.data ? (
              <BillingCard account={account.data} onOpen={() => router.push({ pathname: "/billing/account/[memberId]", params: { memberId: studentId, messId: active.messId } })} />
            ) : account.isError ? (
              <ErrorCard title="Billing" error={account.error} onRetry={() => void account.refetch()} />
            ) : null
          ) : null}
          {canManageStudent && d.status === "ACTIVE" ? <Button label="Delivery address" variant="secondary" onPress={() => setAddrOpen(true)} /> : null}
          {addrOpen ? <AddressSheet messId={active.messId} studentId={studentId} studentName={d.name} onClose={() => setAddrOpen(false)} /> : null}
          <HistoryCard student={d} />
        </>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: 16, gap: 12 },
  name: { fontSize: 22, fontWeight: "700", color: colors.charcoal },
  muted: { fontSize: 13, color: colors.muted },
  small: { fontSize: 12, fontWeight: "700", color: colors.muted, textTransform: "uppercase" },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  hero: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 4 },
  fact: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  factValue: { fontSize: 14, fontWeight: "600", color: colors.charcoal },
  balance: { flexDirection: "row", alignItems: "center", gap: 10 },
  balanceValue: { fontSize: 30, fontWeight: "700", fontVariant: ["tabular-nums"] },
  payment: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 6, gap: 1 },
});
