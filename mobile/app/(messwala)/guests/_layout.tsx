import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function GuestsLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Guests", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="[guestId]" options={{ title: "Guest bill" }} />
      <Stack.Screen name="prices" options={{ title: "Guest prices" }} />
      <Stack.Screen name="revenue" options={{ title: "Guest revenue" }} />
    </Stack>
  );
}
