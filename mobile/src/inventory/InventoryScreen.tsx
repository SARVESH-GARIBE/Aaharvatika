import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { createInventoryItemSchema, discardBatchSchema, STOCK_UNITS, type InventoryBatchView, type StockUnit } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, ListRow, MessChips, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useBatches, useCreateItem, useDiscard, useItems, useMarkUsed } from "./inventory.queries";
import { BATCH_STATE, qty, unitLabel } from "./view";

type Tab = "stock" | "expiry";

export default function InventoryScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const [tab, setTab] = useState<Tab>("stock");
  const [adding, setAdding] = useState(false);
  const items = useItems(active.messId);
  const batches = useBatches(active.messId);
  const query = tab === "stock" ? items : batches;
  const attention = (batches.data?.items ?? []).filter((b) => b.state !== "LATER").length;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.canvas }}
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}
      refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void Promise.all([items.refetch(), batches.refetch()])} colors={[colors.brand600]} />}
    >
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <Chip label={`Stock${items.data?.lowCount ? ` · ${items.data.lowCount} low` : ""}`} on={tab === "stock"} accessibilityLabel="Show stock" onPress={() => setTab("stock")} />
        <Chip label={`Expiry${attention ? ` · ${attention}` : ""}`} on={tab === "expiry"} accessibilityLabel="Show expiry" onPress={() => setTab("expiry")} />
      </View>
      {query.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {query.isError && !query.data ? (
        <ErrorState title="Could not load inventory" message={describeError(query.error).message} requestId={describeError(query.error).requestId} onRetry={() => void query.refetch()} />
      ) : null}
      {tab === "stock" && items.data ? <StockList messId={active.messId} onAdd={() => setAdding(true)} /> : null}
      {tab === "expiry" && batches.data ? <ExpiryList messId={active.messId} /> : null}
      {adding ? <AddItemSheet messId={active.messId} onClose={() => setAdding(false)} /> : null}
    </ScrollView>
  );
}

function StockList({ messId, onAdd }: { messId: string; onAdd: () => void }) {
  const router = useRouter();
  const items = useItems(messId).data;
  if (!items) return null;
  return (
    <View style={{ gap: space.sm }}>
      <Button label="Add ingredient" onPress={onAdd} />
      {items.items.length === 0 ? <EmptyState art="emptyPlate" text="No ingredients yet. Add the first one to start tracking stock." /> : null}
      {items.items.map((i) => (
        <ListRow
          key={i.id}
          title={i.name}
          subtitle={`${qty(i.balance, i.unit)} in stock${i.lowStockLevel ? ` · low at ${qty(i.lowStockLevel, i.unit)}` : ""}`}
          accessibilityLabel={`Open ${i.name}`}
          trailing={i.low ? <Pill text="Low" tone="danger" /> : undefined}
          onPress={() => router.push({ pathname: "/inventory/[itemId]", params: { itemId: i.id, messId } })}
        />
      ))}
    </View>
  );
}

function ExpiryList({ messId }: { messId: string }) {
  const data = useBatches(messId).data;
  const [discarding, setDiscarding] = useState<InventoryBatchView | null>(null);
  const used = useMarkUsed(messId);
  if (!data) return null;
  if (data.items.length === 0) return <EmptyState art="emptyPlate" text="No batches with an expiry date are waiting. Add an expiry date when you record a purchase." />;
  return (
    <View style={{ gap: space.sm }}>
      {used.isError ? <Body tone="error">{describeError(used.error).message}</Body> : null}
      {data.items.map((b) => (
        <Card key={b.id} label={`${b.itemName} batch`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontSize: 16, fontWeight: "700", color: colors.charcoal }}>{b.itemName}</Text>
            <Pill text={BATCH_STATE[b.state].label} tone={BATCH_STATE[b.state].tone} />
          </View>
          <Text style={{ color: colors.muted }}>{`Bought ${qty(b.quantity, b.unit)} on ${formatDay(b.receivedOn)} · expires ${formatDay(b.expiresOn)}`}</Text>
          <Text style={{ color: colors.muted }}>{`${qty(b.inStock, b.unit)} in stock now`}</Text>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button label="Mark used" variant="secondary" onPress={() => used.mutate(b.id)} busy={used.isPending && used.variables === b.id} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label="Discard" variant="danger" onPress={() => setDiscarding(b)} />
            </View>
          </View>
        </Card>
      ))}
      {discarding ? <DiscardSheet messId={messId} batch={discarding} onClose={() => setDiscarding(null)} /> : null}
    </View>
  );
}

function DiscardSheet({ messId, batch, onClose }: { messId: string; batch: InventoryBatchView; onClose: () => void }) {
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("Expired");
  const discard = useDiscard(messId);
  const [problem, setProblem] = useState<string | null>(null);
  function submit() {
    const r = discardBatchSchema.safeParse({ quantity: quantity.trim(), reason: reason.trim() });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the quantity and reason");
    setProblem(null);
    discard.mutate({ batchId: batch.id, body: r.data }, { onSuccess: onClose });
  }
  const err = discard.error ? describeError(discard.error) : null;
  return (
    <Sheet title={`Discard ${batch.itemName}`} onClose={onClose}>
      <Body>{`Writes the quantity off as wasted (${unitLabel(batch.unit)}) and removes this batch from the expiry list.`}</Body>
      <Field label={`Quantity (${unitLabel(batch.unit)})`} keyboardType="decimal-pad" value={quantity} onChangeText={setQuantity} />
      <Field label="Reason" value={reason} onChangeText={setReason} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label="Discard" variant="danger" onPress={submit} busy={discard.isPending} disabled={!quantity.trim() || !reason.trim()} />
      <Button label="Cancel" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}

function AddItemSheet({ messId, onClose }: { messId: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [unit, setUnit] = useState<StockUnit>("KG");
  const [low, setLow] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useCreateItem(messId);
  function submit() {
    const r = createInventoryItemSchema.safeParse({ name, unit, lowStockLevel: low.trim() || null });
    if (!r.success) return setError(r.error.issues[0]?.message ?? "Check the details");
    setError(null);
    create.mutate(r.data, { onSuccess: onClose });
  }
  const err = create.error ? describeError(create.error) : null;
  return (
    <Sheet title="Add ingredient" onClose={onClose}>
      <Field label="Name" value={name} onChangeText={setName} placeholder="Rice" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {STOCK_UNITS.map((u) => (
          <Chip key={u} label={unitLabel(u)} on={unit === u} accessibilityLabel={`Unit ${unitLabel(u)}`} onPress={() => setUnit(u)} />
        ))}
      </View>
      <Field label="Low-stock level (optional)" hint="Shows as Low at or below this amount." keyboardType="decimal-pad" value={low} onChangeText={setLow} />
      {error ? <Body tone="error">{error}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label="Add ingredient" onPress={submit} busy={create.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
