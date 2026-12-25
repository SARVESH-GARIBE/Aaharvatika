import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { voidCollectionRequestSchema, type MealCollectionView } from "@aaharvatika/shared";
import { shiftDate } from "../attendance/AttendanceScreen";
import { describeError } from "../lib/errors";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { useMessToday } from "../today/today.queries";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, MessChips, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useCollections, useVoid } from "./collections.queries";

/** Who collected which meal on a day (the owner sees names; the kitchen only ever sees counts). */
export default function CollectionsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const today = useMessToday(active.messId).data?.businessDate ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? today;
  const list = useCollections(active.messId, date);
  const [voiding, setVoiding] = useState<MealCollectionView | null>(null);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
        <Chip label="‹ Previous" on={false} accessibilityLabel="Previous day" onPress={() => date && setPicked(shiftDate(date, -1))} />
        <Text style={{ flex: 1, textAlign: "center", fontWeight: "700", color: colors.charcoal }}>{date ? formatBusinessDate(date) : "…"}</Text>
        <Chip label="Next ›" on={false} accessibilityLabel="Next day" onPress={() => date && today && date < today && setPicked(shiftDate(date, 1))} />
      </View>
      {list.isPending && date ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.brand600} /> : null}
      {list.isError && !list.data ? <ErrorState title="Could not load collections" message={describeError(list.error).message} requestId={describeError(list.error).requestId} onRetry={() => void list.refetch()} /> : null}
      {list.data ? <Text style={{ color: colors.muted }}>{`${list.data.totals.active} collected${list.data.totals.voided ? ` · ${list.data.totals.voided} voided` : ""}`}</Text> : null}
      {list.data && list.data.items.length === 0 ? <EmptyState art="emptyPlate" text="No meals were collected on this day." /> : null}
      {list.data?.items.map((c) => (
        <Card key={c.id} label={`${c.studentName} ${c.mealName}`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{c.studentName}</Text>
            {c.void ? <Pill text="Voided" tone="danger" /> : <Pill text={c.mealName} tone="success" />}
          </View>
          <Text style={{ color: colors.muted }}>{`${c.mealName} · ${formatTimeIn(c.collectedAt, list.data.timeZone)} · recorded by ${c.collectedByName}${c.attempt > 1 ? ` · attempt ${c.attempt}` : ""}`}</Text>
          {c.void ? <Text style={{ color: colors.danger }}>{`Voided by ${c.void.voidedByName}: ${c.void.reason}`}</Text> : <Button label="Void" variant="secondary" onPress={() => setVoiding(c)} />}
        </Card>
      ))}
      {voiding ? <VoidSheet messId={active.messId} item={voiding} onClose={() => setVoiding(null)} /> : null}
    </ScrollView>
  );
}

function VoidSheet({ messId, item, onClose }: { messId: string; item: MealCollectionView; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const v = useVoid(messId);
  function submit() {
    const r = voidCollectionRequestSchema.safeParse({ reason });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Give a reason");
    setProblem(null);
    v.mutate({ id: item.id, body: r.data }, { onSuccess: onClose });
  }
  const err = v.error ? describeError(v.error) : null;
  return (
    <Sheet title={`Void ${item.studentName}'s ${item.mealName}`} onClose={onClose}>
      <Body>Use this when a collection was recorded by mistake. The student can then collect the meal again.</Body>
      <Field label="Reason" value={reason} onChangeText={setReason} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label="Void collection" variant="danger" onPress={submit} busy={v.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
