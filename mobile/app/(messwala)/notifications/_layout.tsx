import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function NotificationsLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Notifications", headerLeft: () => <MenuButton /> }} />
    </Stack>
  );
}
