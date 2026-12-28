import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function ExpensesLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Expenses", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="new" options={{ title: "Add expense" }} />
      <Stack.Screen name="scan" options={{ title: "Scan a receipt" }} />
      <Stack.Screen name="edit" options={{ title: "Edit expense" }} />
      <Stack.Screen name="[expenseId]" options={{ title: "Expense" }} />
    </Stack>
  );
}
