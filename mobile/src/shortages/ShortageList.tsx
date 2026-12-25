import { Text } from "react-native";
import type { ShortageView } from "@aaharvatika/shared";
import { formatTimeIn } from "../lib/time";
import { Card, Pill } from "../ui/components";
import { colors } from "../ui/theme";
import type { ReactNode } from "react";

const STATUS = { REPORTED: { text: "Waiting for owner", tone: "warning" }, AUTHORIZED: { text: "Students told", tone: "success" }, DISMISSED: { text: "Dismissed", tone: "neutral" } } as const;

/** One shortage report, as both the kitchen and the owner see it (the owner passes the decision buttons as children). */
export function ShortageCard({ item, timeZone, children }: { item: ShortageView; timeZone: string; children?: ReactNode }) {
  const st = STATUS[item.status];
  return (
    <Card label={`${item.mealName} shortage`}>
      <Text style={{ fontWeight: "700", color: colors.charcoal }}>{item.mealName}</Text>
      <Pill text={st.text} tone={st.tone} />
      <Text style={{ color: colors.charcoal }}>{item.itemNames.length ? `Short: ${item.itemNames.join(", ")}` : "The whole meal is running short"}</Text>
      <Text style={{ color: colors.muted }}>{`Reported by ${item.reportedByName} at ${formatTimeIn(item.reportedAt, timeZone)}`}</Text>
      {item.status === "AUTHORIZED" && item.targetCount !== null ? <Text style={{ color: colors.muted }}>{`${item.targetCount} students targeted`}</Text> : null}
      {children}
    </Card>
  );
}
