import { useState } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { describeError } from "../lib/errors";
import { Card, Chip, ErrorState, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useStudentMess } from "./StudentMess";
import { useAttendance } from "./student.queries";

const LETTER = { P: { text: "Present", bg: "#dff3e8", fg: colors.success600 }, A: { text: "Absent", bg: "#fbe3e0", fg: colors.danger }, L: { text: "On leave", bg: "#fbf0d6", fg: colors.warning700 }, "-": { text: "Nothing recorded", bg: colors.surface, fg: colors.muted } } as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function shiftMonth(m: string, by: number): string {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
const title = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** The student's own attendance, a month at a time, as the mess recorded it. */
export default function StudentAttendanceScreen() {
  const { mess } = useStudentMess();
  const [picked, setPicked] = useState<string | null>(null);
  const q = useAttendance(mess.messId, picked);
  if (q.isPending) return <Splash />;
  if (q.isError && !q.data) return <ErrorState title="Could not load your attendance" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} />;
  const a = q.data!;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
        <Chip label="‹ Earlier" on={false} accessibilityLabel="Earlier month" onPress={() => setPicked(shiftMonth(a.month, -1))} />
        <Text style={{ flex: 1, textAlign: "center", fontWeight: "700", color: colors.charcoal }}>{title(a.month)}</Text>
        <Chip label="Later ›" on={false} accessibilityLabel="Later month" onPress={() => a.month < a.businessDate.slice(0, 7) && setPicked(shiftMonth(a.month, 1))} />
      </View>
      <Card title="This month" label="Attendance summary">
        <Text style={{ color: colors.charcoal }}>{`${a.present} present · ${a.absent} absent · ${a.leave} on leave`}</Text>
        {a.present + a.absent + a.leave === 0 ? <Text style={{ color: colors.muted }}>Nothing was recorded this month.</Text> : null}
      </Card>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessibilityLabel="Days of the month">
        {a.days.split("").map((c, i) => {
          const l = LETTER[c as keyof typeof LETTER] ?? LETTER["-"];
          return (
            <View key={i} accessibilityLabel={`Day ${i + 1}: ${l.text}`} style={{ width: 44, height: 44, borderRadius: 10, backgroundColor: l.bg, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ fontSize: 11, color: colors.muted }}>{i + 1}</Text>
              <Text style={{ fontWeight: "800", color: l.fg }}>{c}</Text>
            </View>
          );
        })}
      </View>
      <Text style={{ fontSize: 12, color: colors.muted }}>P present · A absent · L on leave · - nothing recorded</Text>
    </ScrollView>
  );
}
