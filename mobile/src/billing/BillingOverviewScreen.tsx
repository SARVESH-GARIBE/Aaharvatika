import { useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import type { AccountSummary } from "@aaharvatika/shared";
import { formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Avatar, Button, Chip, EmptyState, ListRow, MessChips, Pill, SearchField, StaleBanner } from "../ui/components";
import { colors, space, tabular } from "../ui/theme";
import type { AccountFilter } from "./billing.api";
import { useAccounts, useTodayPayments } from "./billing.queries";
import { ErrorCard, refreshControl, StatCard } from "./parts";
import { ACCOUNT_FILTERS, BALANCE, balanceKind } from "./view";

export const matchesFilter = (a: AccountSummary, f: AccountFilter, q: string) =>
  (f === "all" || balanceKind(a.balancePaise) === f) && (q === "" || a.studentName.toLowerCase().includes(q.toLowerCase()));

export default function BillingOverviewScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const [filter, setFilter] = useState<AccountFilter>("all");
  const [text, setText] = useState("");
  // One read of every account; filtering and search happen on the phone so the totals never change with them.
  const accounts = useAccounts(active.messId, "all");
  const today = useTodayPayments(active.messId);
  const shown = (accounts.data?.accounts ?? []).filter((a) => matchesFilter(a, filter, text.trim()));
  const refetch = () => void Promise.all([accounts.refetch(), today.refetch()]);
  const retry = () => void Promise.all([accounts.isError ? accounts.refetch() : null, today.isError ? today.refetch() : null]);

  const header = (
    <View style={{ gap: space.md, paddingBottom: space.sm }}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={s.stats}>
        <StatCard label="Outstanding" value={accounts.data ? formatPaise(accounts.data.totals.duePaise) : "—"} tone={colors.danger} />
        <StatCard label="In credit" value={accounts.data ? formatPaise(accounts.data.totals.creditPaise) : "—"} tone={colors.success600} />
      </View>
      <View style={s.stats}>
        <StatCard label="Collected today" value={today.data ? formatPaise(today.data.payments.amountPaise) : "—"} />
        <StatCard label="Payments today" value={today.data ? String(today.data.payments.count) : "—"} />
      </View>
      <Button label="Billing months & statements" variant="secondary" onPress={() => router.push("/billing/cycles")} />
      <SearchField label="Search accounts" placeholder="Search by student name" value={text} onChangeText={setText} />
      <View style={s.chips}>
        {ACCOUNT_FILTERS.map((f) => (
          <Chip key={f.value} label={f.label} on={filter === f.value} accessibilityLabel={`Show ${f.label}`} onPress={() => setFilter(f.value)} />
        ))}
      </View>
      {(accounts.isError && accounts.data) || (today.isError && today.data) ? <StaleBanner onRetry={retry} busy={accounts.isFetching || today.isFetching} /> : null}
      {today.isError && !today.data ? <Text style={s.stale}>Could not load today's collections.</Text> : null}
    </View>
  );

  let empty = null;
  if (accounts.isPending) empty = <ActivityIndicator style={{ marginTop: 24 }} color={colors.brand600} />;
  else if (accounts.isError) empty = <ErrorCard title="Could not load student accounts" error={accounts.error} onRetry={() => void accounts.refetch()} />;
  else empty = <EmptyState art="emptyPlate" text={(accounts.data?.accounts.length ?? 0) === 0 ? "No student accounts yet." : "No accounts match."} />;

  return (
    <FlatList
      testID="billing-list"
      style={s.screen}
      contentContainerStyle={s.content}
      data={accounts.isError && !accounts.data ? [] : shown}
      keyExtractor={(a) => a.memberId}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      refreshControl={refreshControl(accounts.isRefetching, refetch)}
      keyboardShouldPersistTaps="handled"
      renderItem={({ item }) => {
        const kind = balanceKind(item.balancePaise);
        return (
          <ListRow
            title={item.studentName}
            subtitle={item.memberStatus !== "ACTIVE" ? (item.memberStatus === "INACTIVE" ? "Deactivated" : "Wrong number") : null}
            accessibilityLabel={`Open billing for ${item.studentName}`}
            leading={<Avatar name={item.studentName} />}
            onPress={() => router.push({ pathname: "/billing/account/[memberId]", params: { memberId: item.memberId, messId: active.messId } })}
            trailing={
              <View style={{ alignItems: "flex-end", gap: 3 }}>
                <Text style={[s.amount, { color: kind === "due" ? colors.danger : kind === "credit" ? colors.success600 : colors.charcoal }]}>{formatPaise(Math.abs(item.balancePaise))}</Text>
                <Pill text={BALANCE[kind].label} tone={BALANCE[kind].tone} />
              </View>
            }
          />
        );
      }}
    />
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  stats: { flexDirection: "row", gap: space.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  amount: { fontSize: 16, fontWeight: "700", ...tabular },
  muted: { fontSize: 13, color: colors.muted },
  stale: { fontSize: 12, color: colors.warning700 },
});
