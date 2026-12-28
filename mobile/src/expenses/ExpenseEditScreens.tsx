import { ActivityIndicator, ScrollView } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, ErrorState } from "../ui/components";
import { colors, space } from "../ui/theme";
import { ExpenseForm } from "./ExpenseForm";
import { useCreateExpense, useExpense, useUpdateExpense } from "./expenses.queries";
import { emptyForm, formFromDetail, localToday } from "./view";

const page = { style: { flex: 1, backgroundColor: colors.canvas }, contentContainerStyle: { padding: space.lg, gap: space.md, paddingBottom: space.xxl }, keyboardShouldPersistTaps: "handled" } as const;

/** A new expense typed by hand. */
export function NewExpenseScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const create = useCreateExpense(active.messId);
  return (
    <ScrollView {...page}>
      <Body tone="muted">Enter what was bought and what was paid. Nothing is saved until you press Save expense.</Body>
      <ExpenseForm
        initial={emptyForm(localToday())}
        saveLabel="Save expense"
        onCancel={() => router.back()}
        onSave={async (request) => {
          const saved = await create.mutateAsync(request);
          router.replace({ pathname: "/expenses/[expenseId]", params: { expenseId: saved.id } });
        }}
      />
    </ScrollView>
  );
}

/** A correction to a saved expense. The server refuses it if someone else changed the expense meanwhile. */
export function EditExpenseScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const { expenseId } = useLocalSearchParams<{ expenseId: string }>();
  const q = useExpense(active.messId, expenseId ?? "");
  const update = useUpdateExpense(active.messId, expenseId ?? "");
  if (q.isPending) return <ActivityIndicator style={{ marginTop: 40 }} color={colors.brand600} />;
  if (q.isError || !q.data) return <ErrorState title="Could not load this expense" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} />;
  const detail = q.data;
  return (
    <ScrollView {...page}>
      <ExpenseForm
        initial={formFromDetail(detail)}
        saveLabel="Save changes"
        onCancel={() => router.back()}
        onSave={async (request) => {
          const { receiptId: _receipt, ...fields } = request;
          await update.mutateAsync({ ...fields, expectedVersion: detail.version });
          router.back();
        }}
      />
    </ScrollView>
  );
}
