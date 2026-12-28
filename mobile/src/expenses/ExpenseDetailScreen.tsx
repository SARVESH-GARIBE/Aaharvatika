import { useState } from "react";
import { ActivityIndicator, Image, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { EXPENSE_CATEGORY_LABELS, EXPENSE_PAYMENT_LABELS } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, EmptyState, ErrorState, Field, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useExpense, useReceiptImage, useVoidExpense } from "./expenses.queries";
import { money } from "./view";

const Row = ({ label, value }: { label: string; value: string }) => (
  <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
    <Text style={{ color: colors.muted }}>{label}</Text>
    <Text style={{ color: colors.charcoal, fontWeight: "600", flexShrink: 1, textAlign: "right" }}>{value}</Text>
  </View>
);

export default function ExpenseDetailScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const { expenseId } = useLocalSearchParams<{ expenseId: string }>();
  const q = useExpense(active.messId, expenseId ?? "");
  const e = q.data;
  const photo = useReceiptImage(active.messId, e?.receiptId ?? null);
  const [deleting, setDeleting] = useState(false);

  if (q.isPending) return <ActivityIndicator style={{ marginTop: 40 }} color={colors.brand600} />;
  if (q.isError || !e) return <ErrorState title="Could not load this expense" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} />;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.canvas }}
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}
    >
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Text style={{ fontSize: 20, fontWeight: "800", color: colors.charcoal, flexShrink: 1 }}>{e.vendor}</Text>
          {e.voided ? <Pill text="Deleted" tone="neutral" /> : null}
        </View>
        <Text style={{ fontSize: 28, fontWeight: "800", color: colors.charcoal }}>{money(e.totalPaise, e.currency)}</Text>
        <Row label="Date" value={formatDay(e.spentOn)} />
        <Row label="Category" value={EXPENSE_CATEGORY_LABELS[e.category]} />
        <Row label="Paid by" value={EXPENSE_PAYMENT_LABELS[e.paymentMethod]} />
        {e.taxPaise > 0 ? <Row label="Tax" value={money(e.taxPaise, e.currency)} /> : null}
        {e.invoiceNumber ? <Row label="Bill number" value={e.invoiceNumber} /> : null}
        {e.gstin ? <Row label="GSTIN" value={e.gstin} /> : null}
        {e.notes ? <Row label="Notes" value={e.notes} /> : null}
        {e.voided && e.voidReason ? <Body tone="muted">{`Deleted because: ${e.voidReason}`}</Body> : null}
      </Card>

      {e.lines.length > 0 ? (
        <Card title="Items">
          {e.lines.map((l) => (
            <View key={l.id} style={{ gap: 2 }} accessibilityLabel={`${l.name} ${money(l.amountPaise, e.currency)}`}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                <Text style={{ color: colors.charcoal, fontWeight: "600", flexShrink: 1 }}>{l.name}</Text>
                <Text style={{ color: colors.charcoal, fontWeight: "700" }}>{money(l.amountPaise, e.currency)}</Text>
              </View>
              {l.quantity ? <Text style={{ color: colors.muted }}>{`${l.quantity}${l.unitPricePaise !== null ? ` × ${money(l.unitPricePaise, e.currency)}` : ""}`}</Text> : null}
              {l.stock ? <Text style={{ color: colors.success600 }}>{`Added to stock: ${l.stock.quantity} ${l.stock.unit} of ${l.stock.itemName}`}</Text> : null}
            </View>
          ))}
        </Card>
      ) : null}

      {e.receiptId ? (
        <Card title="Receipt photo">
          {photo.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
          {photo.isError ? (
            <>
              <Body tone="error">{describeError(photo.error).message}</Body>
              <Button label="Try again" variant="secondary" onPress={() => void photo.refetch()} />
            </>
          ) : null}
          {photo.data ? <Image source={{ uri: photo.data }} accessibilityLabel="Receipt photo" style={{ width: "100%", height: 420, borderRadius: 12, backgroundColor: "#00000008" }} resizeMode="contain" /> : null}
        </Card>
      ) : null}

      <Card title="History">
        {e.history.length === 0 ? <EmptyState text="No history yet." /> : null}
        {e.history.map((h) => (
          <View key={`${h.version}-${h.at}`} style={{ gap: 2 }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`${{ CREATED: "Added", EDITED: "Corrected", STOCKED: "Added to stock", VOIDED: "Deleted" }[h.action]} by ${h.by}`}</Text>
            <Text style={{ color: colors.muted }}>{formatDay(h.at)}</Text>
            {h.changes.map((c) => (
              <Text key={c} style={{ color: colors.muted }}>{`• ${c}`}</Text>
            ))}
          </View>
        ))}
      </Card>

      {!e.voided ? (
        <View style={{ gap: 8 }}>
          <Button label="Edit expense" onPress={() => router.push({ pathname: "/expenses/edit", params: { expenseId: e.id } })} />
          <Button label="Delete expense" variant="danger" onPress={() => setDeleting(true)} />
        </View>
      ) : null}
      {deleting ? <DeleteSheet messId={active.messId} id={e.id} vendor={e.vendor} onClose={() => setDeleting(false)} onDone={() => router.back()} /> : null}
    </ScrollView>
  );
}

/** "Delete" voids the expense: it leaves the totals and exports, and stays on record with the reason. */
function DeleteSheet({ messId, id, vendor, onClose, onDone }: { messId: string; id: string; vendor: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const del = useVoidExpense(messId, id);
  function submit() {
    if (reason.trim().length < 3) return setProblem("Give a reason, at least 3 characters.");
    setProblem(null);
    del.mutate(reason.trim(), { onSuccess: onDone, onError: (err) => setProblem(describeError(err).message) });
  }
  return (
    <Sheet title="Delete this expense?" onClose={del.isPending ? () => undefined : onClose}>
      <Body>{`${vendor} will no longer count in your totals or exports. It stays in the history with your reason.`}</Body>
      <Field label="Why is it being deleted?" value={reason} onChangeText={setReason} maxLength={200} error={problem} />
      <Button label="Delete expense" variant="danger" onPress={submit} busy={del.isPending} />
      <Button label="Keep it" variant="secondary" onPress={onClose} disabled={del.isPending} />
    </Sheet>
  );
}
