import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { recordStockMovementSchema, type InventoryItemView } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { parseRupees } from "../lib/money";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, Pill, Sheet, StatTile } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useItems, useMovements, useRecordMovement } from "./inventory.queries";
import { KIND_LABEL, qty, RECORD_KINDS } from "./view";

export default function ItemScreen() {
  const { active } = useActiveMess();
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  const items = useItems(active.messId);
  const moves = useMovements(active.messId, itemId ?? "");
  const [recording, setRecording] = useState(false);
  const item = items.data?.items.find((i) => i.id === itemId);

  if (items.isPending) return <ActivityIndicator style={{ marginTop: 40 }} color={colors.brand600} />;
  if (items.isError || !items.data) return <ErrorState title="Could not load this ingredient" message={describeError(items.error).message} requestId={describeError(items.error).requestId} onRetry={() => void items.refetch()} />;
  if (!item) return <EmptyState art="emptyPlate" text="This ingredient was not found." />;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.canvas }}
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}
      refreshControl={<RefreshControl refreshing={moves.isRefetching} onRefresh={() => void Promise.all([items.refetch(), moves.refetch()])} colors={[colors.brand600]} />}
    >
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ fontSize: 20, fontWeight: "800", color: colors.charcoal }}>{item.name}</Text>
          {item.low ? <Pill text="Low stock" tone="danger" /> : null}
        </View>
        <StatTile label="In stock" value={qty(item.balance, item.unit)} />
        {item.lowStockLevel ? <Text style={{ color: colors.muted }}>{`Shows as low at ${qty(item.lowStockLevel, item.unit)}`}</Text> : null}
      </Card>
      <Button label="Record stock change" onPress={() => setRecording(true)} />
      <Text style={{ fontSize: 16, fontWeight: "700", color: colors.charcoal }}>History</Text>
      {moves.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {moves.isError ? <Body tone="error">{describeError(moves.error).message}</Body> : null}
      {moves.data && moves.data.items.length === 0 ? <EmptyState text="Nothing recorded yet." /> : null}
      {moves.data?.items.map((m) => (
        <Card key={m.id} label={`${KIND_LABEL[m.kind]} ${m.quantity}`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{KIND_LABEL[m.kind]}</Text>
            <Text style={{ fontWeight: "700", color: m.quantity.startsWith("-") ? colors.danger : colors.success600 }}>{qty(m.quantity, m.unit)}</Text>
          </View>
          <Text style={{ color: colors.muted }}>{`${formatDay(m.occurredOn)} · balance ${qty(m.balanceAfter, m.unit)}`}</Text>
          {m.supplier || m.reason ? <Text style={{ color: colors.muted }}>{[m.supplier, m.reason].filter(Boolean).join(" · ")}</Text> : null}
        </Card>
      ))}
      {recording ? <RecordSheet messId={active.messId} item={item} businessDate={items.data.businessDate} onClose={() => setRecording(false)} /> : null}
    </ScrollView>
  );
}

function RecordSheet({ messId, item, businessDate, onClose }: { messId: string; item: InventoryItemView; businessDate: string; onClose: () => void }) {
  const [kind, setKind] = useState<(typeof RECORD_KINDS)[number]["value"]>("PURCHASE");
  const [amount, setAmount] = useState("");
  const [cost, setCost] = useState("");
  const [supplier, setSupplier] = useState("");
  const [expires, setExpires] = useState("");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const record = useRecordMovement(messId, item.id);

  function submit() {
    const common = { occurredOn: businessDate, reason: reason.trim() };
    const body =
      kind === "ADJUSTMENT"
        ? { kind, countedQuantity: amount.trim(), ...common }
        : kind === "PURCHASE"
          ? { kind, quantity: amount.trim(), ...common, expiresOn: expires.trim() || null, supplier: supplier.trim(), costPaise: cost.trim() ? parseRupees(cost) : null }
          : { kind, quantity: amount.trim(), ...common };
    if (kind === "PURCHASE" && cost.trim() && body && "costPaise" in body && body.costPaise === null) return setProblem("Enter the cost in rupees, e.g. 450 or 450.50");
    const r = recordStockMovementSchema.safeParse(body);
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the details");
    setProblem(null);
    record.mutate(r.data, { onSuccess: onClose });
  }
  const err = record.error ? describeError(record.error) : null;
  return (
    <Sheet title={`Record stock — ${item.name}`} onClose={onClose}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {RECORD_KINDS.map((k) => (
          <Chip key={k.value} label={k.label} on={kind === k.value} accessibilityLabel={`Kind ${k.label}`} onPress={() => setKind(k.value)} />
        ))}
      </View>
      <Field label={kind === "ADJUSTMENT" ? `Counted now (${qty("", item.unit).trim()})` : `Quantity (${qty("", item.unit).trim()})`} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      {kind === "PURCHASE" ? (
        <>
          <Field label="Cost in ₹ (optional)" keyboardType="decimal-pad" value={cost} onChangeText={setCost} />
          <Field label="Supplier (optional)" value={supplier} onChangeText={setSupplier} />
          <Field label="Expiry date (optional, YYYY-MM-DD)" value={expires} onChangeText={setExpires} autoCapitalize="none" keyboardType="numbers-and-punctuation" />
        </>
      ) : null}
      <Field label={kind === "WASTAGE" || kind === "ADJUSTMENT" ? "Reason" : "Note (optional)"} value={reason} onChangeText={setReason} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label="Save" onPress={submit} busy={record.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
