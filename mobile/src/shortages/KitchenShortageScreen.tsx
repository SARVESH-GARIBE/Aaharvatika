import { useState } from "react";
import { RefreshControl, ScrollView, Text } from "react-native";
import { describeError } from "../lib/errors";
import { useKitchenMenus, useKitchenToday } from "../kitchen/kitchen.queries";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { ShortageCard } from "./ShortageList";
import { useKitchenShortages, useReportShortage } from "./shortages.queries";

/** Tell the owner a meal (or some of its published items) is running short; the owner decides whether students are told. */
export default function KitchenShortageScreen() {
  const today = useKitchenToday();
  const menus = useKitchenMenus();
  const list = useKitchenShortages();
  const report = useReportShortage();
  const [mealId, setMealId] = useState<string | null>(null);
  const [items, setItems] = useState<string[]>([]);
  const [sent, setSent] = useState(false);

  if (today.isPending || list.isPending) return <Splash />;
  if (today.isError && !today.data) return <ErrorState title="Could not load today" message={describeError(today.error).message} requestId={describeError(today.error).requestId} onRetry={() => void today.refetch()} />;
  const meals = today.data!.meals.filter((m) => !m.closed);
  const day = menus.data?.days.find((d) => d.date === today.data!.date);
  const menuItems = day?.meals.find((m) => m.mealTypeId === mealId)?.items ?? [];
  const toggle = (n: string) => setItems((cur) => (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]));
  const submit = () => mealId && report.mutate({ mealTypeId: mealId, itemNames: items }, { onSuccess: () => { setSent(true); setMealId(null); setItems([]); } });

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      <Card title="Report a shortage">
        {meals.length === 0 ? <Body tone="muted">No meal is open today.</Body> : <Body tone="muted">Which meal is running short?</Body>}
        {meals.map((m) => (
          <Chip key={m.mealTypeId} label={m.name} on={mealId === m.mealTypeId} onPress={() => { setMealId(m.mealTypeId); setItems([]); setSent(false); }} />
        ))}
        {mealId && menuItems.length > 0 ? (
          <>
            <Text style={{ color: colors.muted }}>Pick the items that ran short, or none if the whole meal did.</Text>
            {menuItems.map((i) => (
              <Chip key={i.id} label={i.name} on={items.includes(i.name)} onPress={() => toggle(i.name)} />
            ))}
          </>
        ) : null}
        {report.error ? <Body tone="error">{describeError(report.error).message}</Body> : null}
        {sent ? <Body>Reported. The owner will decide whether to tell students.</Body> : null}
        <Button label="Report shortage" onPress={submit} disabled={!mealId} busy={report.isPending} />
      </Card>
      <Text style={{ fontSize: 16, fontWeight: "700", color: colors.charcoal }}>Reported today</Text>
      {list.data?.items.length === 0 ? <EmptyState art="emptyPlate" text="Nothing has been reported today." /> : null}
      {list.data?.items.map((i) => <ShortageCard key={i.id} item={i} timeZone={list.data!.timeZone} />)}
    </ScrollView>
  );
}
