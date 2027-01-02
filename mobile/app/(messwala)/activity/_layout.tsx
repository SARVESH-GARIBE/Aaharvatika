import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function ActivityLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Activity log", headerLeft: () => <MenuButton /> }} />
    </Stack>
  );
}
