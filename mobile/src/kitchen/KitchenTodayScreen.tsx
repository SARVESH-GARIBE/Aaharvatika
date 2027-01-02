import { RefreshControl, ScrollView, Text, View } from "react-native";
import { COOKING_STATUSES, type TodayMealView } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatBusinessDate } from "../lib/time";
import KitchenGuests from "../guests/KitchenGuests";
import { useRouter } from "expo-router";
import { KitchenMealChanges } from "../meal-requests/KitchenMealChanges";
import { MealCard } from "../today/TodayScreen";
import { COOKING } from "../today/view";
import { Body, Button, Chip, EmptyState, ErrorState, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useKitchenToday, useSetCooking } from "./kitchen.queries";

export default function KitchenTodayScreen() {
  const today = useKitchenToday();
  const cooking = useSetCooking();
  const router = useRouter();
  if (today.isPending) return <Splash />;
  if (today.isError && !today.data) return <ErrorState title="Could not load today" message={describeError(today.error).message} requestId={describeError(today.error).requestId} onRetry={() => void today.refetch()} />;
  const data = today.data!;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.canvas }}
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}
      refreshControl={<RefreshControl refreshing={today.isRefetching} onRefresh={() => void today.refetch()} colors={[colors.brand600]} />}
    >
      <Text style={{ fontSize: 20, fontWeight: "800", color: colors.charcoal }}>{data.mess.name}</Text>
      <Text style={{ color: colors.muted }}>{formatBusinessDate(data.date)}</Text>
      <Button label="Notifications" variant="secondary" onPress={() => router.push("/kitchen-notifications")} />
      <KitchenMealChanges />
      {cooking.isError ? <Body tone="error">{describeError(cooking.error).message}</Body> : null}
      {data.meals.length === 0 ? <EmptyState art="emptyPlate" text="No meals are set up for today." /> : null}
      {data.meals.map((meal) => (
        <View key={meal.mealTypeId} style={{ gap: space.sm }}>
          <MealCard meal={meal as TodayMealView} timeZone={data.timeZone} />
          {!meal.closed ? (
            <View style={{ flexDirection: "row", gap: space.sm, flexWrap: "wrap" }}>
              {COOKING_STATUSES.map((st) => (
                <Chip
                  key={st}
                  label={COOKING[st].text}
                  on={meal.cooking.status === st}
                  accessibilityLabel={`${meal.name} cooking ${COOKING[st].text}`}
                  onPress={() => meal.cooking.status !== st && cooking.mutate({ date: data.date, mealTypeId: meal.mealTypeId, status: st })}
                />
              ))}
            </View>
          ) : null}
        </View>
      ))}
      <KitchenGuests />
    </ScrollView>
  );
}
