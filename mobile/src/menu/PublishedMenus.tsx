import { Text, View } from "react-native";
import type { PublishedMenusResponse } from "@aaharvatika/shared";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { Card, EmptyState, Pill } from "../ui/components";
import { colors, space } from "../ui/theme";

/** The published menus (the one shape the server returns to owners, kitchen and students alike), day by day. */
export function PublishedMenus({ data }: { data: PublishedMenusResponse }) {
  if (data.days.length === 0) return <EmptyState art="emptyPlate" text="No menu is published yet." />;
  return (
    <View style={{ gap: space.md }}>
      {data.days.map((day) => (
        <Card key={day.date} title={formatBusinessDate(day.date) + (day.date === data.businessDate ? " · Today" : "")}>
          {day.closure ? <Pill text={`Closed${day.closure.reason ? `: ${day.closure.reason}` : ""}`} tone="danger" /> : null}
          {day.meals.length === 0 && !day.closure ? <Text style={{ color: colors.muted }}>No meals published for this day.</Text> : null}
          {day.meals.map((m) => (
            <View key={m.mealTypeId} style={{ gap: 2 }} accessibilityLabel={`${m.name} menu`}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={{ fontWeight: "700", color: colors.charcoal }}>{m.name}</Text>
                <Text style={{ color: colors.muted }}>{`${formatTimeIn(m.service.startsAt, data.timeZone)} – ${formatTimeIn(m.service.endsAt, data.timeZone)}`}</Text>
              </View>
              {m.items.map((i) => (
                <Text key={i.id} style={{ color: colors.charcoal }}>{`• ${i.name}${i.note ? ` (${i.note})` : ""}`}</Text>
              ))}
              {m.note ? <Text style={{ color: colors.muted }}>{m.note}</Text> : null}
            </View>
          ))}
        </Card>
      ))}
    </View>
  );
}
