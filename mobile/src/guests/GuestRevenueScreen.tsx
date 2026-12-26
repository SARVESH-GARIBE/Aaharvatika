import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { shiftDate } from "../attendance/AttendanceScreen";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";
import { formatBusinessDate } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { useMessToday } from "../today/today.queries";
import { Card, Chip, EmptyState, ErrorState, SectionTitle, StatTile } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useGuestReport } from "./guests.queries";

const RANGES = [
  { key: "7", label: "Last 7 days", days: 6 },
  { key: "30", label: "Last 30 days", days: 29 },
  { key: "90", label: "Last 90 days", days: 89 },
] as const;

/** Guest money for a period: billed, collected and still owed. Guests are never part of the student accounts or the platform fee. */
export default function GuestRevenueScreen() {
  const { active } = useActiveMess();
  const today = useMessToday(active.messId).data?.businessDate ?? null;
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("30");
  const days = RANGES.find((r) => r.key === range)!.days;
  const from = today ? shiftDate(today, -days) : null;
  const q = useGuestReport(active.messId, from, today);
  const r = q.data;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}>
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        {RANGES.map((x) => <Chip key={x.key} label={x.label} on={range === x.key} accessibilityLabel={x.label} onPress={() => setRange(x.key)} />)}
      </View>
      {q.isPending && today ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError && !r ? <ErrorState title="Could not load the report" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} /> : null}
      {r ? (
        <>
          <Text style={{ color: colors.muted }}>{`${formatBusinessDate(r.from)} to ${formatBusinessDate(r.to)} · ${r.meals} guest meals in ${r.entries} entries`}</Text>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <StatTile label="Billed" value={formatPaise(r.billedPaise)} />
            <StatTile label="Collected" value={formatPaise(r.collectedPaise)} />
            <StatTile label="Still owed" value={formatPaise(r.outstandingPaise)} tone={r.outstandingPaise > 0 ? colors.warning700 : undefined} />
          </View>
          {r.entries === 0 ? <EmptyState art="emptyPlate" text="No guest meals in this period." /> : null}
          {r.byMeal.length > 0 ? (
            <Card title="By meal">
              {r.byMeal.map((m) => <Line key={m.mealTypeId} left={`${m.mealName} · ${m.meals}`} right={formatPaise(m.billedPaise)} />)}
            </Card>
          ) : null}
          {r.entries > 0 ? (
            <Card title="Payment state">
              <Line left="Not paid" right={String(r.byState.pending)} />
              <Line left="Part paid" right={String(r.byState.partial)} />
              <Line left="Paid" right={String(r.byState.paid)} />
            </Card>
          ) : null}
          {r.byDay.length > 0 ? (
            <>
              <SectionTitle>By day</SectionTitle>
              <Card>{r.byDay.map((d) => <Line key={d.date} left={`${formatBusinessDate(d.date)} · ${d.meals}`} right={`${formatPaise(d.collectedPaise)} of ${formatPaise(d.billedPaise)}`} />)}</Card>
            </>
          ) : null}
          {r.cancelledEntries > 0 ? <Text style={{ color: colors.muted }}>{`${r.cancelledEntries} cancelled ${r.cancelledEntries === 1 ? "entry is" : "entries are"} left out of these figures.`}</Text> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

function Line({ left, right }: { left: string; right: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: colors.charcoal, flexShrink: 1 }}>{left}</Text>
      <Text style={{ color: colors.charcoal, fontWeight: "600" }}>{right}</Text>
    </View>
  );
}
