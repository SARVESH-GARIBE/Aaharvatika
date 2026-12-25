import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function DeliveriesLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Deliveries", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="[tripId]" options={{ title: "Trip" }} />
    </Stack>
  );
}
