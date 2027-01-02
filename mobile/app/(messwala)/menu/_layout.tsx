import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export const unstable_settings = { initialRouteName: "index" };

export default function MenuLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Published menu", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="edit" options={{ title: "Edit menu" }} />
      <Stack.Screen name="meal-types" options={{ title: "Meals and times" }} />
      <Stack.Screen name="templates" options={{ title: "Weekly templates" }} />
      <Stack.Screen name="template" options={{ title: "Edit week" }} />
      <Stack.Screen name="share" options={{ title: "Student menu link" }} />
      <Stack.Screen name="withdraw" options={{ title: "Withdraw menus" }} />
      <Stack.Screen name="publications" options={{ title: "Publication history" }} />
      <Stack.Screen name="publication" options={{ title: "Publication" }} />
      <Stack.Screen name="history" options={{ title: "Meal history" }} />
    </Stack>
  );
}
