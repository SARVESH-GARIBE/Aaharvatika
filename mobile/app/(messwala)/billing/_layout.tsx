import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

/** Opening a deeper screen straight from the menu still has this stack's first screen under it (Back works). */
export const unstable_settings = { initialRouteName: "index" };

export default function BillingLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Billing", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="account/[memberId]" options={{ title: "Student billing" }} />
      <Stack.Screen name="cycles/index" options={{ title: "Billing months" }} />
      <Stack.Screen name="cycles/[cycleId]" options={{ title: "Month" }} />
      <Stack.Screen name="statement/[statementId]" options={{ title: "Statement" }} />
      <Stack.Screen name="plans" options={{ title: "Plans and items", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="plan/[planId]" options={{ title: "Plan" }} />
      <Stack.Screen name="items" options={{ title: "Items" }} />
      <Stack.Screen name="policy" options={{ title: "Billing policy", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="subscriptions" options={{ title: "Subscriptions", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="adjustments" options={{ title: "Meal adjustments", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="aaharvatika-fee" options={{ title: "Aaharvatika fee", headerLeft: () => <MenuButton /> }} />
    </Stack>
  );
}
