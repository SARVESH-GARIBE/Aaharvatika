import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, EXPENSE_PAYMENT_LABELS, type ExpenseCategory } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl } from "react-native";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { localDate } from "../lib/id";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, ListRow, MessChips, SectionTitle, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import { createExpense, expenseKey, getSummary, listExpenses } from "./expenses.api";
import { ExpenseSheet, type ExpensePayload } from "./ExpenseSheet";

/** "2026-12" moved by whole months. */
const shiftMonth = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + by, 1)).toISOString().slice(0, 7);

export default function ExpensesScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  return <Expenses key={active.messId} messId={active.messId} chips={<MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />} />;
}

function Expenses({ messId, chips }: { messId: string; chips: React.ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [category, setCategory] = useState<ExpenseCategory | undefined>();
  const [vendor, setVendor] = useState("");
  const [month, setMonth] = useState(() => localDate().slice(0, 7));
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: [...expenseKey(messId), "list", category ?? "", vendor.trim()], queryFn: ({ signal }) => listExpenses(messId, category, vendor.trim() || undefined, signal) });
  const summary = useQuery({ queryKey: [...expenseKey(messId), "summary", month], queryFn: ({ signal }) => getSummary(messId, month, signal) });
  const save = useMutation({
    mutationFn: (p: ExpensePayload) => createExpense(messId, { ...p, receiptId: null }),
    onSuccess: (created) => {
      setAdding(false);
      void qc.invalidateQueries({ queryKey: expenseKey(messId) });
      router.push({ pathname: "/expenses/[expenseId]", params: { expenseId: created.id, messId } });
    },
  });
  const refreshing = list.isRefetching || summary.isRefetching;

  return (
    <Page refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void Promise.all([list.refetch(), summary.refetch()])} colors={[colors.brand600]} />}>
      {chips}
      <Button label="Add expense" onPress={() => (save.reset(), setAdding(true))} />

      <Card title={`Spent in ${month}`}>
        <ChipRow>
          <Chip label="Previous month" on={false} onPress={() => setMonth(shiftMonth(month, -1))} />
          <Chip label="Next month" on={false} onPress={() => setMonth(shiftMonth(month, 1))} />
        </ChipRow>
        {summary.isError ? <Body tone="error">{describeError(summary.error).message}</Body> : null}
        {summary.data ? <Body>{`${formatPaise(summary.data.totalPaise)} · ${summary.data.count} expense(s)`}</Body> : null}
        {summary.data?.byCategory.map((c) => (
          <Body key={c.category} tone="muted">{`${EXPENSE_CATEGORY_LABELS[c.category]} · ${formatPaise(c.totalPaise)}`}</Body>
        ))}
        {summary.data?.foreign.map((f) => (
          <Body key={f.currency} tone="muted">{`${f.currency} ${(f.totalPaise / 100).toFixed(2)} (${f.count}, not added to rupees)`}</Body>
        ))}
      </Card>

      <SectionTitle>History</SectionTitle>
      <Field label="Search vendor" value={vendor} onChangeText={setVendor} />
      <ChipRow>
        <Chip label="All" on={!category} onPress={() => setCategory(undefined)} />
        {EXPENSE_CATEGORIES.map((c) => (
          <Chip key={c} label={EXPENSE_CATEGORY_LABELS[c]} on={category === c} onPress={() => setCategory(c)} />
        ))}
      </ChipRow>
      {list.isPending ? <Splash /> : null}
      {list.isError && !list.data ? <ErrorState title="Could not load expenses" message={describeError(list.error).message} requestId={describeError(list.error).requestId} onRetry={() => void list.refetch()} /> : null}
      {list.data && list.data.items.length === 0 ? <EmptyState text={category || vendor ? "No expenses match these filters." : "No expenses yet. Add one above."} /> : null}
      {list.data && list.data.items.length > 0 ? <Body tone="muted">{`Total listed: ${formatPaise(list.data.totalPaise)}${list.data.truncated ? " (newest 200 shown)" : ""}`}</Body> : null}
      {list.data?.items.map((e) => (
        <ListRow
          key={e.id}
          title={`${e.vendor}${e.voided ? " (voided)" : ""}`}
          subtitle={`${formatDay(e.spentOn)} · ${EXPENSE_CATEGORY_LABELS[e.category]} · ${EXPENSE_PAYMENT_LABELS[e.paymentMethod]}\n${e.currency === "INR" ? formatPaise(e.totalPaise) : `${e.currency} ${(e.totalPaise / 100).toFixed(2)}`}`}
          accessibilityLabel={`Open expense ${e.vendor}`}
          onPress={() => router.push({ pathname: "/expenses/[expenseId]", params: { expenseId: e.id, messId } })}
        />
      ))}
      {adding ? <ExpenseSheet saving={save.isPending} error={save.error} submitLabel="Save expense" onSubmit={(p) => save.mutate(p)} onClose={() => setAdding(false)} /> : null}
    </Page>
  );
}
