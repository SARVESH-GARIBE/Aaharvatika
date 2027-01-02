import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function Layout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Expenses", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="[expenseId]" options={{ title: "Expense" }} />
    </Stack>
  );
}
