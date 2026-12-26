import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { createGuestMealSchema, type GuestMealView } from "@aaharvatika/shared";
import { shiftDate } from "../attendance/AttendanceScreen";
import { useIdempotencyKey } from "../billing/idempotency";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";
import { formatBusinessDate } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { useMessToday } from "../today/today.queries";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, MessChips, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useCreateGuest, useGuestPrices, useGuests } from "./guests.queries";
import { STATE_LABEL, STATE_TONE, STATUS_LABEL, STATUS_TONE } from "./view";

/** Guests of the mess for one day: registered ahead, or walk-ins. Each is its own bill, kept apart from students. */
export default function GuestsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const today = useMessToday(active.messId).data?.businessDate ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? today;
  const list = useGuests(active.messId, date);
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
        <Chip label="‹ Previous" on={false} accessibilityLabel="Previous day" onPress={() => date && setPicked(shiftDate(date, -1))} />
        <Text style={{ flex: 1, textAlign: "center", fontWeight: "700", color: colors.charcoal }}>{date ? formatBusinessDate(date) : "…"}</Text>
        <Chip label="Next ›" on={false} accessibilityLabel="Next day" onPress={() => date && setPicked(shiftDate(date, 1))} />
      </View>
      <Button label="Add a guest" onPress={() => setAdding(true)} disabled={!date} />
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button label="Guest prices" variant="secondary" onPress={() => router.push("/guests/prices")} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Guest revenue" variant="secondary" onPress={() => router.push("/guests/revenue")} />
        </View>
      </View>
      {list.isPending && date ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.brand600} /> : null}
      {list.isError && !list.data ? <ErrorState title="Could not load guests" message={describeError(list.error).message} requestId={describeError(list.error).requestId} onRetry={() => void list.refetch()} /> : null}
      {list.data && list.data.items.length === 0 ? <EmptyState art="emptyPlate" text="No guests for this day." /> : null}
      {list.data?.items.map((g) => <GuestCard key={g.id} guest={g} onPress={() => router.push({ pathname: "/guests/[guestId]", params: { guestId: g.id } })} />)}
      {adding && date ? <AddGuestSheet messId={active.messId} date={date} today={today} onClose={() => setAdding(false)} /> : null}
    </ScrollView>
  );
}

function GuestCard({ guest: g, onPress }: { guest: GuestMealView; onPress: () => void }) {
  return (
    <Card label={`${g.guestName} ${g.mealName}`}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
        <Text style={{ flex: 1, fontWeight: "700", color: colors.charcoal }}>{g.guestName}</Text>
        <Pill text={STATUS_LABEL[g.status]} tone={STATUS_TONE[g.status]} />
      </View>
      <Text style={{ color: colors.muted }}>{`${g.mealName} × ${g.quantity} · ${formatPaise(g.amountPaise)}`}</Text>
      {g.paymentState ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Pill text={STATE_LABEL[g.paymentState]} tone={STATE_TONE[g.paymentState]} />
          {g.duePaise > 0 ? <Text style={{ color: colors.muted }}>{`${formatPaise(g.duePaise)} due`}</Text> : null}
        </View>
      ) : null}
      <Button label="Open bill" variant="secondary" onPress={onPress} />
    </Card>
  );
}

/** Register a guest ahead, or record a walk-in who is eating now. The price is the mess's guest price for the meal. */
function AddGuestSheet({ messId, date, today, onClose }: { messId: string; date: string; today: string | null; onClose: () => void }) {
  const prices = useGuestPrices(messId);
  const create = useCreateGuest(messId);
  const idem = useIdempotencyKey();
  const [name, setName] = useState("");
  const [serviceDate, setServiceDate] = useState(date);
  const [mealTypeId, setMealTypeId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [walkIn, setWalkIn] = useState(date === today);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const meals = (prices.data?.items ?? []).filter((m) => !m.archived);
  const chosen = meals.find((m) => m.mealTypeId === mealTypeId);
  const qty = Number(quantity);
  const total = chosen?.pricePaise != null && Number.isInteger(qty) && qty > 0 ? chosen.pricePaise * qty : null;

  function submit() {
    const r = createGuestMealSchema.safeParse({ guestName: name, serviceDate, mealTypeId: mealTypeId ?? "", quantity: qty, collectNow: walkIn, note: note.trim() || null });
    if (!r.success) {
      const next: Record<string, string | null> = {};
      for (const i of r.error.issues) next[String(i.path[0])] ??= i.path[0] === "mealTypeId" ? "Choose a meal" : i.message;
      return setErrors(next);
    }
    setErrors({});
    create.mutate({ body: r.data, key: idem.keyFor(r.data) }, { onSuccess: () => (idem.reset(), onClose()) });
  }
  const err = create.error ? describeError(create.error) : null;

  return (
    <Sheet title="Add a guest" onClose={create.isPending ? () => undefined : onClose}>
      <Field label="Guest name" value={name} onChangeText={setName} error={errors["guestName"] ?? null} autoCapitalize="words" />
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.charcoal }}>Meal</Text>
        {prices.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {meals.map((m) => (
            <Chip key={m.mealTypeId} label={m.pricePaise === null ? `${m.mealName} (no price)` : `${m.mealName} · ${formatPaise(m.pricePaise)}`} on={mealTypeId === m.mealTypeId} accessibilityLabel={`Meal ${m.mealName}`} onPress={() => setMealTypeId(m.mealTypeId)} />
          ))}
        </View>
        {chosen && chosen.pricePaise === null ? <Body tone="error">{`Set a guest price for ${chosen.mealName} first (Guest prices).`}</Body> : null}
        {errors["mealTypeId"] ? <Body tone="error">{errors["mealTypeId"]}</Body> : null}
      </View>
      <Field label="How many guests" keyboardType="number-pad" value={quantity} onChangeText={setQuantity} error={errors["quantity"] ?? null} />
      <Field label="Date of the meal (YYYY-MM-DD)" value={serviceDate} onChangeText={(v) => (setServiceDate(v), setWalkIn(v === today))} error={errors["serviceDate"] ?? null} autoCapitalize="none" keyboardType="numbers-and-punctuation" />
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Chip label="Eating now (walk-in)" on={walkIn} accessibilityLabel="Walk-in, eating now" onPress={() => serviceDate === today && setWalkIn(true)} />
        <Chip label="Register ahead" on={!walkIn} accessibilityLabel="Register ahead" onPress={() => setWalkIn(false)} />
      </View>
      <Field label="Note (optional)" value={note} onChangeText={setNote} error={errors["note"] ?? null} />
      {total !== null ? <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`Bill: ${formatPaise(total)}`}</Text> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      {err?.requestId ? <Text style={{ fontSize: 12, color: colors.muted }}>Reference: {err.requestId}</Text> : null}
      <Button label={walkIn ? "Record walk-in" : "Register guest"} onPress={submit} busy={create.isPending} disabled={chosen?.pricePaise === null} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={create.isPending} />
    </Sheet>
  );
}
