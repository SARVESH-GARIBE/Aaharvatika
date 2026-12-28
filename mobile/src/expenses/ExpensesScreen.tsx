import { useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, type ExpenseCategory, type ExpenseView } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, ListRow, MessChips, Pill, StatTile, StaleBanner } from "../ui/components";
import { ExportSheet } from "../ui/ExportSheet";
import { colors, space } from "../ui/theme";
import { exportPath } from "./expenses.api";
import { useExpenses, useExpenseSummary } from "./expenses.queries";
import { localToday, money, PERIODS, periodRange, queryOf, type PeriodKey } from "./view";

export function ExpenseRow({ expense, onPress }: { expense: ExpenseView; onPress: () => void }) {
  return (
    <ListRow
      title={expense.vendor}
      subtitle={`${formatDay(expense.spentOn)} · ${EXPENSE_CATEGORY_LABELS[expense.category]}`}
      accessibilityLabel={`Open expense ${expense.vendor}, ${money(expense.totalPaise, expense.currency)}`}
      onPress={onPress}
      trailing={
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <Text style={[s.amount, expense.voided && { textDecorationLine: "line-through", color: colors.muted }]}>{money(expense.totalPaise, expense.currency)}</Text>
          {expense.voided ? <Pill text="Deleted" tone="neutral" /> : expense.hasReceipt ? <Pill text="Receipt" tone="info" /> : null}
        </View>
      }
    />
  );
}

export default function ExpensesScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const today = localToday();
  const [period, setPeriod] = useState<PeriodKey>("month");
  const [category, setCategory] = useState<ExpenseCategory | null>(null);
  const [exporting, setExporting] = useState(false);
  const query = queryOf(period, category, today);
  const list = useExpenses(active.messId, query);
  const summary = useExpenseSummary(active.messId, undefined);
  const range = periodRange(period, today);
  const failedFresh = list.isError && (!list.data || list.isPlaceholderData);
  const stale = list.isError && !!list.data && !list.isPlaceholderData;
  const items = failedFresh ? [] : (list.data?.items ?? []);
  const periodWords = period === "all" ? "all dates" : `${formatDay(range.from ?? today)} to ${formatDay(range.to ?? today)}`;

  const header = (
    <View style={{ gap: space.md, paddingBottom: space.sm }}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={{ gap: 8 }}>
        <Button label="Scan a receipt" onPress={() => router.push("/expenses/scan")} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button label="Add expense" variant="secondary" onPress={() => router.push("/expenses/new")} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="Export" variant="secondary" onPress={() => setExporting(true)} />
          </View>
        </View>
      </View>

      <Card title="This month">
        {summary.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
        {summary.isError ? <Body tone="error">{describeError(summary.error).message}</Body> : null}
        {summary.data ? (
          <>
            <StatTile label={`${summary.data.count} expense${summary.data.count === 1 ? "" : "s"} in ${summary.data.month}`} value={formatPaise(summary.data.totalPaise)} />
            {summary.data.byCategory.map((c) => (
              <View key={c.category} style={s.split}>
                <Text style={s.splitName}>{EXPENSE_CATEGORY_LABELS[c.category]}</Text>
                <Text style={s.splitValue}>{formatPaise(c.totalPaise)}</Text>
              </View>
            ))}
            {summary.data.foreign.map((f) => (
              <Text key={f.currency} style={{ color: colors.muted }}>{`Also ${money(f.totalPaise, f.currency)} (${f.count}), kept apart from rupees`}</Text>
            ))}
          </>
        ) : null}
      </Card>

      <Text style={s.label}>Period</Text>
      <View style={s.chips}>
        {PERIODS.map((p) => (
          <Chip key={p.key} label={p.label} on={period === p.key} accessibilityLabel={`Show ${p.label}`} onPress={() => setPeriod(p.key)} />
        ))}
      </View>
      <Text style={s.label}>Category</Text>
      <View style={s.chips}>
        <Chip label="All" on={category === null} accessibilityLabel="Show all categories" onPress={() => setCategory(null)} />
        {EXPENSE_CATEGORIES.map((c) => (
          <Chip key={c} label={EXPENSE_CATEGORY_LABELS[c]} on={category === c} accessibilityLabel={`Show ${EXPENSE_CATEGORY_LABELS[c]}`} onPress={() => setCategory(category === c ? null : c)} />
        ))}
      </View>
      {stale ? <StaleBanner onRetry={() => void list.refetch()} busy={list.isFetching} /> : null}
      {list.data && !failedFresh ? (
        <StatTile label={`${items.filter((i) => !i.voided).length} expense${items.filter((i) => !i.voided).length === 1 ? "" : "s"}, ${periodWords}`} value={formatPaise(list.data.totalPaise)} />
      ) : null}
      {list.data && !failedFresh && list.data.foreign.map((f) => (
        <Text key={f.currency} style={{ color: colors.muted }}>{`Also ${money(f.totalPaise, f.currency)} (${f.count}) in ${f.currency}`}</Text>
      ))}
      {list.data?.truncated && !failedFresh ? <Body tone="muted">Older matching expenses are not listed. Choose a shorter period to see them.</Body> : null}
    </View>
  );

  let empty = null;
  if (list.isPending) empty = <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} />;
  else if (failedFresh) empty = <ErrorState title="Could not load expenses" message={describeError(list.error).message} requestId={describeError(list.error).requestId} onRetry={() => void list.refetch()} />;
  else empty = <EmptyState art="emptyPlate" text={category || period !== "all" ? "No expenses for these filters. Try another period or category, or add one." : "No expenses yet. Scan a receipt or add one by hand."} />;

  return (
    <>
      <FlatList
        style={s.screen}
        contentContainerStyle={s.content}
        data={items}
        keyExtractor={(e) => e.id}
        renderItem={({ item }) => <ExpenseRow expense={item} onPress={() => router.push({ pathname: "/expenses/[expenseId]", params: { expenseId: item.id } })} />}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isPending} onRefresh={() => void Promise.all([list.refetch(), summary.refetch()])} colors={[colors.brand600]} />}
      />
      {exporting ? (
        <ExportSheet
          title="Export expenses"
          describe={`Every expense that is not deleted, for ${periodWords}${category ? `, category ${EXPENSE_CATEGORY_LABELS[category]}` : ", all categories"}. The file lists each bill item by item.`}
          path={exportPath(active.messId)}
          query={{ ...(query.from ? { from: query.from } : {}), ...(query.to ? { to: query.to } : {}), ...(query.category ? { category: query.category } : {}) }}
          baseName="expenses"
          onClose={() => setExporting(false)}
        />
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  label: { fontSize: 13, fontWeight: "600", color: colors.charcoal },
  amount: { fontSize: 16, fontWeight: "800", color: colors.charcoal },
  split: { flexDirection: "row", justifyContent: "space-between" },
  splitName: { color: colors.muted },
  splitValue: { fontWeight: "700", color: colors.charcoal },
});
