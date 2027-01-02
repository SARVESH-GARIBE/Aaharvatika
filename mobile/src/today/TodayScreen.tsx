import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import type { AttentionItem, TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { useActiveMess } from "../mess/ActiveMess";
import { describeError } from "../lib/errors";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { useIsFocused, useRouter } from "expo-router";
import { Body, Button, Illustration, MessChips, Pill, Splash, StaleBanner, TONE } from "../ui/components";
import { mealArt } from "../ui/Illustration";
import { colors, radius, shadow, space, tabular } from "../ui/theme";
import { useMessToday } from "./today.queries";
import { COOKING, PHASE, collectionProgress, plural, sortAttention } from "./view";

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <View style={s.figure}>
      <Text style={s.figureValue}>{value}</Text>
      <Text style={s.figureLabel}>{label}</Text>
    </View>
  );
}

export function MealCard({ meal, timeZone }: { meal: TodayMealView; timeZone: string }) {
  const c = meal.counts;
  const progress = collectionProgress(c);
  return (
    <View style={[s.card, meal.closed && s.cardClosed]} accessibilityLabel={`${meal.name} card`}>
      <View style={s.row}>
        <View style={s.mealTitle}>
          <Illustration name={mealArt(meal.name)} width={44} />
          <Text style={s.mealName}>{meal.name}</Text>
        </View>
        {meal.service ? <Text style={s.time}>{`${formatTimeIn(meal.service.startsAt, timeZone)} – ${formatTimeIn(meal.service.endsAt, timeZone)}`}</Text> : null}
      </View>
      <View style={s.pills}>
        {meal.closed ? (
          <Pill text="Closed" tone="danger" />
        ) : (
          <>
            {meal.service ? <Pill text={PHASE[meal.service.phase].text} tone={PHASE[meal.service.phase].tone} /> : <Pill text="No service time" tone="neutral" />}
            <Pill text={`Cooking: ${COOKING[meal.cooking.status].text}`} tone={COOKING[meal.cooking.status].tone} />
          </>
        )}
      </View>

      {meal.closed ? (
        <Text style={s.closed}>
          Closed — nothing to prepare or collect{meal.closure?.reason ? ` (${meal.closure.reason})` : ""}.{c.collected > 0 ? ` ${c.collected} collected before the closure.` : ""}
        </Text>
      ) : (
        <>
          <View style={s.figures}>
            <Figure label="To prepare" value={c.expectedTotal} />
            <Figure label="Served" value={c.collected} />
            <Figure label="Pending" value={c.remaining} />
          </View>
          {/* Numbers only (the mobile app shows no charts): how many of the expected students have collected. */}
          <Text style={s.collected} accessibilityLabel={`${meal.name} collection ${c.collected} of ${c.expectedStudents}, ${progress} percent`}>
            {`${c.collected} of ${c.expectedStudents} collected (${progress}%)`}
          </Text>
          <Text style={s.small}>
            {`${c.scheduled} on plan − ${c.skipped} skipped + ${plural(c.extraMeals, "extra meal")}`}
            {c.guests > 0 ? ` + ${plural(c.guests, "guest")}` : ""}
            {c.basis === "PROVISIONAL" && c.cutoffAt ? ` · cutoff ${formatTimeIn(c.cutoffAt, timeZone)}` : c.basis === "CUTOFF_PASSED" ? " · cutoff passed" : ""}
          </Text>
          {meal.items.length > 0 ? (
            <View style={s.pills}>
              {meal.items.map((i) => (
                <Pill key={i.itemId} tone="info" text={`${i.name}: ${i.extra > 0 ? `+${i.extra}` : ""}${i.extra > 0 && i.fewer > 0 ? " / " : ""}${i.fewer > 0 ? `−${i.fewer}` : ""}`} />
              ))}
            </View>
          ) : null}
        </>
      )}

      <View style={s.menu}>
        {meal.menu ? (
          <Text style={s.menuText}>
            <Text style={s.menuLabel}>Menu: </Text>
            {meal.menu.items.map((i) => i.name).join(", ") || "—"}
            {meal.menu.note ? ` · ${meal.menu.note}` : ""}
          </Text>
        ) : (
          <Text style={s.muted}>No menu published.</Text>
        )}
      </View>
    </View>
  );
}

export function AttentionList({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) return null;
  return (
    <View style={s.card} accessibilityLabel="Needs attention">
      <Text style={s.mealName}>Needs attention</Text>
      {sortAttention(items).map((a) => (
        <View key={a.code} style={[s.alert, { backgroundColor: TONE[a.severity].bg }]}>
          <Text style={[s.alertTitle, { color: TONE[a.severity].fg }]}>{a.title}</Text>
          <Text style={s.small}>{a.detail}</Text>
        </View>
      ))}
    </View>
  );
}

export function TodayContent({ data }: { data: TodayResponse }) {
  return (
    <>
      <AttentionList items={data.attention} />
      {data.meals.length === 0 ? (
        <View style={[s.card, { alignItems: "center" }]}>
          <Illustration name="emptyPlate" width={150} />
          <Text style={s.mealName}>No meals today</Text>
          <Body tone="muted">This mess has no meal types set up for today.</Body>
        </View>
      ) : (
        data.meals.map((m) => <MealCard key={m.mealTypeId} meal={m} timeZone={data.timeZone} />)
      )}
    </>
  );
}

export default function TodayScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const focused = useIsFocused();
  const router = useRouter();
  const q = useMessToday(active.messId, focused);

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}>
      <View>
        <Text style={s.messName}>{q.data?.mess.name ?? active.messName}</Text>
        <Text style={s.muted}>{q.data ? formatBusinessDate(q.data.date) : " "}</Text>
      </View>

      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} label="Choose mess" />

      <Button label="Notifications" variant="secondary" onPress={() => router.push("/notifications")} />

      {q.isPending ? <Splash /> : null}
      {q.isError && !q.data ? (
        <View style={s.card}>
          <Text style={s.mealName}>Could not load Today</Text>
          <Body tone="error">{describeError(q.error).message}</Body>
          {describeError(q.error).requestId ? <Text style={s.small}>Reference: {describeError(q.error).requestId}</Text> : null}
          <Button label="Try again" onPress={() => void q.refetch()} />
        </View>
      ) : null}
      {q.isError && q.data ? <StaleBanner onRetry={() => void q.refetch()} busy={q.isFetching} /> : null}
      {q.data ? <TodayContent data={q.data} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xxl },
  messName: { fontSize: 24, lineHeight: 30, fontWeight: "700", color: colors.charcoal },
  muted: { fontSize: 13, color: colors.muted },
  small: { fontSize: 12, color: colors.muted },
  card: { backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: space.lg, gap: space.md, ...shadow },
  cardClosed: { borderColor: "#f1c9c3" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  mealTitle: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 },
  mealName: { fontSize: 18, fontWeight: "700", color: colors.charcoal },
  time: { fontSize: 13, color: colors.muted, ...tabular },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  figures: { flexDirection: "row", gap: space.sm },
  figure: { flex: 1, backgroundColor: colors.canvas, borderRadius: radius.control, paddingVertical: space.md, alignItems: "center", borderWidth: 1, borderColor: colors.line },
  figureValue: { fontSize: 26, fontWeight: "700", color: colors.charcoal, ...tabular },
  figureLabel: { fontSize: 12, color: colors.muted },
  collected: { fontSize: 14, fontWeight: "700", color: colors.brand700, ...tabular },
  closed: { fontSize: 14, color: colors.danger, backgroundColor: "#fbe6e3", borderRadius: 10, padding: 10 },
  menu: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space.sm },
  menuText: { fontSize: 14, color: colors.charcoal, lineHeight: 20 },
  menuLabel: { fontWeight: "700" },
  alert: { borderRadius: radius.control, padding: space.md, gap: 2 },
  alertTitle: { fontSize: 14, fontWeight: "700" },
});
