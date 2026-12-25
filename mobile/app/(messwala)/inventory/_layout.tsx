import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function InventoryLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Inventory", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="[itemId]" options={{ title: "Ingredient" }} />
    </Stack>
  );
}
