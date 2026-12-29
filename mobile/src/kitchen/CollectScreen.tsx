import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { DineInMealStatus } from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";
import { Body, Button, Card, Field, Pill } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useConfirmMeal, useKitchenSummary, useStudentSearch } from "./kitchen.queries";

const STATUS: Record<DineInMealStatus, { label: string; tone: "success" | "warning" | "neutral" | "info" }> = {
  COLLECTED: { label: "Collected", tone: "success" },
  AVAILABLE: { label: "Ready now", tone: "info" },
  UPCOMING: { label: "Coming up", tone: "neutral" },
  MISSED: { label: "Missed", tone: "neutral" },
  CLOSED: { label: "Closed", tone: "warning" },
  NOT_SERVED: { label: "Not served", tone: "neutral" },
  NOT_INCLUDED: { label: "Not included", tone: "neutral" },
};

/**
 * Dine-in collection: find the student at the counter by name and confirm the meal they are having. Students carry no pass
 * or QR code. The server decides eligibility and refuses a second confirmation; this screen only shows its answer.
 */
export default function CollectScreen() {
  const summary = useKitchenSummary();
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const search = useStudentSearch(q);
  const confirm = useConfirmMeal();
  const [done, setDone] = useState<string | null>(null);

  const record = (memberId: string, mealTypeId: string, name: string, mealName: string) => {
    if (confirm.isPending) return;
    setDone(null);
    confirm.mutate({ memberId, mealTypeId }, { onSuccess: () => setDone(`${name}: ${mealName} recorded.`) });
  };
  const refused = confirm.error instanceof ApiError ? confirm.error : null;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
      <Card title="Confirm by name">
        <Field label="Student name" value={typed} onChangeText={setTyped} autoCapitalize="words" autoCorrect={false} placeholder="At least 2 letters" />
        <Button label="Search" onPress={() => { setDone(null); confirm.reset(); setQ(typed.trim()); }} disabled={typed.trim().length < 2} />
      </Card>

      {done ? <Body>{done}</Body> : null}
      {confirm.isError ? <Body tone="error">{refused?.code === "ALREADY_COLLECTED" ? "This meal was already collected." : describeError(confirm.error).message}</Body> : null}

      {q.length >= 2 && search.isPending ? <Body>Searching…</Body> : null}
      {search.isError ? <Body tone="error">{describeError(search.error).message}</Body> : null}
      {search.data && search.data.students.length === 0 ? <Body>No student found with that name.</Body> : null}
      {search.data?.students.map((s) => (
        <Card key={s.memberId} title={s.name}>
          {s.meals.map((m) => (
            <View key={m.mealTypeId} style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ fontWeight: "700", color: colors.charcoal }}>{m.mealName}</Text>
                <Pill text={STATUS[m.status].label} tone={STATUS[m.status].tone} />
              </View>
              {m.status === "AVAILABLE" ? <Button label={`Confirm ${m.mealName}`} onPress={() => record(s.memberId, m.mealTypeId, s.name, m.mealName)} busy={confirm.isPending} /> : null}
            </View>
          ))}
        </Card>
      ))}

      <Card title="Collected today">
        {summary.data?.meals.length ? summary.data.meals.map((m) => <Text key={m.mealTypeId} style={{ color: colors.charcoal }}>{`${m.name}: ${m.collected}${m.closed ? " (closed)" : ""}`}</Text>) : <Text style={{ color: colors.muted }}>No meals are published for today.</Text>}
      </Card>
    </ScrollView>
  );
}
