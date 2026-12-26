import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { setGuestPriceSchema, type GuestPriceView } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";
import { parseRupees } from "../lib/money";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, ErrorState, Field } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useGuestPrices, useSetGuestPrice } from "./guests.queries";

/** What a guest pays per meal. A change applies to new entries only: entries already made keep the price they were made at. */
export default function GuestPricesScreen() {
  const { active } = useActiveMess();
  const q = useGuestPrices(active.messId);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}>
      <Body>A guest price applies to new entries only. Entries already made keep the price they were made at.</Body>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load prices" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} /> : null}
      {q.data?.items.filter((m) => !m.archived).map((m) => <PriceRow key={m.mealTypeId} messId={active.messId} meal={m} />)}
    </ScrollView>
  );
}

function PriceRow({ messId, meal }: { messId: string; meal: GuestPriceView }) {
  const set = useSetGuestPrice(messId);
  const [value, setValue] = useState(meal.pricePaise === null ? "" : String(meal.pricePaise / 100));
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  function submit() {
    const paise = parseRupees(value);
    const r = setGuestPriceSchema.safeParse({ pricePaise: paise ?? 0 });
    if (paise === null || !r.success) return setProblem(paise === null ? "Enter a price in rupees, e.g. 120 or 99.50" : (r.error?.issues[0]?.message ?? "Enter a valid price"));
    setProblem(null);
    set.mutate({ mealTypeId: meal.mealTypeId, pricePaise: r.data.pricePaise }, { onSuccess: () => setSaved(true) });
  }
  const err = set.error ? describeError(set.error) : null;
  return (
    <Card title={meal.mealName}>
      <Text style={{ color: colors.muted }}>{meal.pricePaise === null ? "No guest price yet: guests cannot be added for this meal." : `Now ${formatPaise(meal.pricePaise)} per guest`}</Text>
      <Field label={`${meal.mealName} guest price (₹)`} keyboardType="decimal-pad" value={value} onChangeText={(v) => (setValue(v), setSaved(false))} error={problem} />
      {err ? <Body tone="error">{err.message}</Body> : null}
      <View>
        <Button label={saved ? "Saved" : "Save price"} onPress={submit} busy={set.isPending} />
      </View>
    </Card>
  );
}
