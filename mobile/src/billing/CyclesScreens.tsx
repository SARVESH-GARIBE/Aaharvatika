import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Card, Illustration, ListRow, Pill } from "../ui/components";
import { colors } from "../ui/theme";
import { CycleClose, OpenCycle } from "./CycleActions";
import { useCycles, useCycleSummary, useStatement } from "./billing.queries";
import { EntryRow, ErrorCard, p, refreshControl, Row, TotalsRows } from "./parts";
import { formatMonth } from "./view";


export function CyclesScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const q = useCycles(active.messId);
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={refreshControl(q.isRefetching, () => void q.refetch())}>
      {q.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {q.isError && !q.data ? <ErrorCard title="Could not load billing months" error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data?.nextMonthToOpen ? <OpenCycle messId={active.messId} month={q.data.nextMonthToOpen} /> : null}
      {q.data && q.data.cycles.length === 0 ? (
        <Card title="No billing months yet">
          <Illustration name="emptyPlate" width={140} />
          <Body tone="muted">A billing month can be opened once a billing policy is set.</Body>
        </Card>
      ) : null}
      {q.data?.cycles.map((c) => (
        <ListRow
          key={c.id}
          title={formatMonth(c.month)}
          subtitle={`${formatDay(c.periodStart)} – ${formatDay(c.periodEnd)}`}
          accessibilityLabel={`Open ${formatMonth(c.month)}`}
          onPress={() => router.push({ pathname: "/billing/cycles/[cycleId]", params: { cycleId: c.id, messId: active.messId } })}
          trailing={<Pill text={c.state === "OPEN" ? "Open" : "Closed"} tone={c.state === "OPEN" ? "success" : "neutral"} />}
        />
      ))}
    </ScrollView>
  );
}

export function CycleScreen() {
  const { cycleId = "" } = useLocalSearchParams<{ cycleId: string }>();
  const { active } = useActiveMess();
  const router = useRouter();
  const q = useCycleSummary(active.messId, cycleId);
  const d = q.data;
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={refreshControl(q.isRefetching, () => void q.refetch())}>
      {q.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {q.isError && !d ? <ErrorCard title="Could not load this month" error={q.error} onRetry={() => void q.refetch()} /> : null}
      {d ? (
        <>
          <Text style={s.heading}>{formatMonth(d.cycle.month)}</Text>
          <Card title="Totals">
            <Text style={p.muted}>{d.basis === "FROZEN" ? "Final: taken from the closed statements." : "Live: the ledger so far. Not final until the month is closed."}</Text>
            <TotalsRows t={d.totals} />
          </Card>
          <CycleClose messId={active.messId} cycleId={cycleId} month={d.cycle.month} isOpen={d.cycle.state === "OPEN"} />
          <Card title="Students">
            {d.accounts.length === 0 ? <Text style={p.muted}>No accounts in this month.</Text> : null}
            {d.accounts.map((a) => (
              <Pressable
                key={a.memberId}
                disabled={!a.statementId}
                accessibilityRole={a.statementId ? "button" : "text"}
                accessibilityLabel={a.statementId ? `Open statement for ${a.studentName}` : `${a.studentName} (no statement until the month closes)`}
                onPress={() => a.statementId && router.push({ pathname: "/billing/statement/[statementId]", params: { statementId: a.statementId, messId: active.messId } })}
                style={s.account}
              >
                <View style={{ flex: 1 }}>
                  <Text style={p.value}>{a.studentName}</Text>
                  <Text style={p.muted}>{a.statementId ? "Statement ›" : "No statement yet"}</Text>
                </View>
                <Text style={p.value}>{formatPaise(a.closingBalancePaise)}</Text>
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}
    </ScrollView>
  );
}

export function StatementScreen() {
  const { statementId = "" } = useLocalSearchParams<{ statementId: string }>();
  const { active } = useActiveMess();
  const q = useStatement(active.messId, statementId);
  const d = q.data;
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={refreshControl(q.isRefetching, () => void q.refetch())}>
      {q.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {q.isError && !d ? <ErrorCard title="Could not load this statement" error={q.error} onRetry={() => void q.refetch()} /> : null}
      {d ? (
        <>
          <View style={{ gap: 2 }}>
            <Text style={s.heading}>{d.studentName}</Text>
            <Text style={p.muted}>{`Statement · ${formatMonth(d.month)}`}</Text>
          </View>
          <Card title="Summary">
            <TotalsRows t={d} />
            <Row label="Entries" value={String(d.entryCount)} />
          </Card>
          <Card title="Charges and payments">{d.lines.length === 0 ? <Text style={p.muted}>No entries this month.</Text> : d.lines.map((e) => <EntryRow key={e.id} entry={e} />)}</Card>
        </>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: 16, gap: 12, paddingBottom: 28 },
  heading: { fontSize: 22, fontWeight: "700", color: colors.charcoal },
  title: { fontSize: 17, fontWeight: "700", color: colors.charcoal },
  account: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: 10, minHeight: 52 },
});
