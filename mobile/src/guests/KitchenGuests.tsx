import { Text, View } from "react-native";
import { describeError } from "../lib/errors";
import { Body, Button, Card, Pill, SectionTitle } from "../ui/components";
import { colors } from "../ui/theme";
import { useKitchenCollectGuest, useKitchenGuests } from "./guests.queries";

/**
 * Today's guests for the kitchen: who and how many, and a button for when they are served. No prices here. A guest
 * already served (even by someone else a moment ago) cannot be served twice: the server says so and this shows it.
 */
export default function KitchenGuests() {
  const q = useKitchenGuests();
  const collect = useKitchenCollectGuest();
  const items = q.data?.items ?? [];
  if (!q.data || items.length === 0) return null; // nothing to show, nothing to say
  const err = collect.error ? describeError(collect.error) : null;
  return (
    <View style={{ gap: 12 }}>
      <SectionTitle>Guests today</SectionTitle>
      {err ? <Body tone="error">{err.message}</Body> : null}
      {items.map((g) => (
        <Card key={g.id} label={`${g.guestName} ${g.mealName}`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text style={{ flex: 1, fontWeight: "700", color: colors.charcoal }}>{g.guestName}</Text>
            {g.status === "COLLECTED" ? <Pill text="Served" tone="success" /> : <Pill text="Waiting" tone="info" />}
          </View>
          <Text style={{ color: colors.muted }}>{`${g.mealName} × ${g.quantity}${g.note ? ` · ${g.note}` : ""}`}</Text>
          {g.status === "REGISTERED" ? <Button label="Serve" onPress={() => collect.mutate(g.id)} busy={collect.isPending && collect.variables === g.id} /> : null}
        </Card>
      ))}
    </View>
  );
}
