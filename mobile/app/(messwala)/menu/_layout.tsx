import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export const unstable_settings = { initialRouteName: "index" };

export default function MenuLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Published menu", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="edit" options={{ title: "Edit menu" }} />
    </Stack>
  );
}
