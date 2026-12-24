import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

/** Opening a deeper screen straight from the menu still has this stack's first screen under it (Back works). */
export const unstable_settings = { initialRouteName: "index" };

export default function MoreLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "More", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="account" options={{ title: "Account" }} />
      <Stack.Screen name="about" options={{ title: "About" }} />
    </Stack>
  );
}
