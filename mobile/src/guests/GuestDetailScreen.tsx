import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { cancelGuestMealSchema, recordGuestPaymentSchema, type GuestPaymentMethod, type GuestPaymentView } from "@aaharvatika/shared";
import { useIdempotencyKey } from "../billing/idempotency";
import { METHODS, METHOD_LABEL } from "../billing/view";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { parseRupees } from "../lib/money";
import { useActiveMess } from "../mess/ActiveMess";
import { useMessToday } from "../today/today.queries";
import { Body, Button, Card, Chip, ErrorState, Field, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useCancelGuest, useCancelGuestPayment, useCollectGuest, useGuest, useGuestPayment } from "./guests.queries";
import { STATE_LABEL, STATE_TONE, STATUS_LABEL, STATUS_TONE } from "./view";

type Open = null | { kind: "pay" } | { kind: "cancel-entry" } | { kind: "cancel-payment"; payment: GuestPaymentView };

/** One guest's bill: what is owed, the payments (cancelled ones stay on record with their reason) and what can still be done. */
export default function GuestDetailScreen() {
  const { active } = useActiveMess();
  const { guestId } = useLocalSearchParams<{ guestId: string }>();
  const id = guestId ?? "";
  const today = useMessToday(active.messId).data?.businessDate;
  const q = useGuest(active.messId, id);
  const collect = useCollectGuest(active.messId);
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const g = q.data;
  const livePayments = g?.payments.filter((p) => p.cancelledAt === null) ?? [];
  const collectError = collect.error ? describeError(collect.error) : null;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}>
      {q.isPending ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.brand600} /> : null}
      {q.isError && !g ? <ErrorState title="Could not load this guest" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} /> : null}
      {notice ? <Body>{notice}</Body> : null}
      {g ? (
        <>
          <Card label={g.guestName}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
              <Text style={{ flex: 1, fontSize: 18, fontWeight: "700", color: colors.charcoal }}>{g.guestName}</Text>
              <Pill text={STATUS_LABEL[g.status]} tone={STATUS_TONE[g.status]} />
            </View>
            <Text style={{ color: colors.muted }}>{`${g.mealName} × ${g.quantity} on ${formatDay(g.serviceDate)}`}</Text>
            {g.note ? <Text style={{ color: colors.muted }}>{`Note: ${g.note}`}</Text> : null}
            {g.status === "CANCELLED" ? <Text style={{ color: colors.danger }}>{`Cancelled: ${g.cancelReason ?? ""}`}</Text> : null}
          </Card>
          <Card title="Bill">
            <Row label={`${g.quantity} × ${formatPaise(g.unitPricePaise)}`} value={formatPaise(g.amountPaise)} />
            <Row label="Paid" value={formatPaise(g.paidPaise)} />
            <Row label="Still due" value={formatPaise(g.duePaise)} bold />
            {g.paymentState ? <Pill text={STATE_LABEL[g.paymentState]} tone={STATE_TONE[g.paymentState]} /> : null}
          </Card>
          <Card title="Payments">
            {g.payments.length === 0 ? <Text style={{ color: colors.muted }}>No payment recorded yet.</Text> : null}
            {g.payments.map((p) => (
              <View key={p.id} style={{ gap: 4, paddingVertical: 4 }} accessible accessibilityLabel={`Payment ${formatPaise(p.amountPaise)}`}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ color: p.cancelledAt ? colors.muted : colors.charcoal, textDecorationLine: p.cancelledAt ? "line-through" : "none" }}>{`${formatPaise(p.amountPaise)} · ${METHOD_LABEL[p.method]} · ${formatDay(p.receivedOn)}`}</Text>
                  {p.cancelledAt ? <Pill text="Cancelled" tone="danger" /> : null}
                </View>
                {p.cancelledAt ? <Text style={{ color: colors.danger }}>{`Reason: ${p.cancelReason ?? ""}`}</Text> : <Button label="Cancel this payment" variant="secondary" onPress={() => setOpen({ kind: "cancel-payment", payment: p })} />}
              </View>
            ))}
          </Card>
          {g.status !== "CANCELLED" && g.duePaise > 0 && today ? <Button label="Record payment" onPress={() => setOpen({ kind: "pay" })} /> : null}
          {g.status === "REGISTERED" && g.serviceDate === today ? <Button label="Mark as served" variant="secondary" busy={collect.isPending} onPress={() => collect.mutate(g.id, { onSuccess: () => setNotice("Marked as served.") })} /> : null}
          {collectError ? <Body tone="error">{collectError.message}</Body> : null}
          {g.status === "REGISTERED" && livePayments.length === 0 ? <Button label="Cancel this entry" variant="danger" onPress={() => setOpen({ kind: "cancel-entry" })} /> : null}
          {g.status === "REGISTERED" && livePayments.length > 0 ? <Text style={{ color: colors.muted }}>Cancel the payments first to cancel this entry.</Text> : null}
        </>
      ) : null}
      {g && open?.kind === "pay" ? <PaySheet messId={active.messId} id={g.id} dueAfter={g.duePaise} today={today} onClose={() => setOpen(null)} onDone={setNotice} /> : null}
      {g && open?.kind === "cancel-entry" ? <ReasonSheet title="Cancel this guest entry" body="Use this when the guest did not come or the entry was a mistake. The reason stays on record." action="Cancel entry" messId={active.messId} id={g.id} mode="entry" onClose={() => setOpen(null)} /> : null}
      {g && open?.kind === "cancel-payment" ? <ReasonSheet title={`Cancel the payment of ${formatPaise(open.payment.amountPaise)}`} body="The payment will count for nothing. The reason stays on record." action="Cancel payment" messId={active.messId} id={g.id} mode="payment" paymentId={open.payment.id} onClose={() => setOpen(null)} /> : null}
    </ScrollView>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
      <Text style={{ color: colors.charcoal, fontWeight: bold ? "700" : "400" }}>{label}</Text>
      <Text style={{ color: colors.charcoal, fontWeight: bold ? "700" : "400" }}>{value}</Text>
    </View>
  );
}

function PaySheet({ messId, id, dueAfter, today, onClose, onDone }: { messId: string; id: string; dueAfter: number; today: string | undefined; onClose: () => void; onDone: (m: string) => void }) {
  const pay = useGuestPayment(messId, id);
  const idem = useIdempotencyKey();
  const [amount, setAmount] = useState(String(dueAfter / 100));
  const [method, setMethod] = useState<GuestPaymentMethod>("CASH");
  const [receivedOn, setReceivedOn] = useState(today ?? "");
  const [errors, setErrors] = useState<Record<string, string | null>>({});

  function submit() {
    const paise = parseRupees(amount);
    const r = recordGuestPaymentSchema.safeParse({ amountPaise: paise ?? -1, method, receivedOn });
    if (paise === null || !r.success) {
      const next: Record<string, string | null> = { amount: paise === null ? "Enter an amount in rupees, e.g. 250 or 250.50" : null };
      if (!r.success) for (const i of r.error.issues) if (i.path[0] !== "amountPaise") next[String(i.path[0])] ??= i.message;
      if (!r.success && paise !== null) next["amount"] = r.error.issues.find((i) => i.path[0] === "amountPaise")?.message ?? null;
      return setErrors(next);
    }
    setErrors({});
    pay.mutate({ body: r.data, key: idem.keyFor(r.data) }, { onSuccess: (m) => (idem.reset(), onDone(`Payment of ${formatPaise(r.data.amountPaise)} recorded. ${m.paymentState === "PAID" ? "The bill is paid." : `${formatPaise(m.duePaise)} still due.`}`), onClose()) });
  }
  const err = pay.error ? describeError(pay.error) : null;
  return (
    <Sheet title="Record payment" onClose={pay.isPending ? () => undefined : onClose}>
      <Field label="Amount (₹)" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} error={errors["amount"] ?? null} />
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.charcoal }}>Method</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {METHODS.map((m) => (
            <Chip key={m.value} label={m.label} on={method === m.value} accessibilityLabel={`Method ${m.label}`} onPress={() => setMethod(m.value)} />
          ))}
        </View>
      </View>
      <Field label="Received on (YYYY-MM-DD)" value={receivedOn} onChangeText={setReceivedOn} error={errors["receivedOn"] ?? null} hint="Not in the future." autoCapitalize="none" keyboardType="numbers-and-punctuation" />
      {err ? <Body tone="error">{err.message}</Body> : null}
      {err?.requestId ? <Text style={{ fontSize: 12, color: colors.muted }}>Reference: {err.requestId}</Text> : null}
      <Button label="Record payment" onPress={submit} busy={pay.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={pay.isPending} />
    </Sheet>
  );
}

function ReasonSheet(p: { title: string; body: string; action: string; messId: string; id: string; mode: "entry" | "payment"; paymentId?: string; onClose: () => void; run?: unknown }) {
  const cancelEntry = useCancelGuest(p.messId, p.id);
  const cancelPayment = useCancelGuestPayment(p.messId, p.id);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const m = p.mode === "entry" ? cancelEntry : cancelPayment;
  function submit() {
    const r = cancelGuestMealSchema.safeParse({ reason });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Give a reason");
    setProblem(null);
    if (p.mode === "entry") cancelEntry.mutate(r.data, { onSuccess: p.onClose });
    else cancelPayment.mutate({ paymentId: p.paymentId ?? "", reason: r.data.reason }, { onSuccess: p.onClose });
  }
  const err = m.error ? describeError(m.error) : null;
  return (
    <Sheet title={p.title} onClose={p.onClose}>
      <Body>{p.body}</Body>
      <Field label="Reason" value={reason} onChangeText={setReason} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label={p.action} variant="danger" onPress={submit} busy={m.isPending} />
      <Button label="Keep it" variant="secondary" onPress={p.onClose} />
    </Sheet>
  );
}
