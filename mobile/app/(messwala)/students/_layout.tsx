import { Stack } from "expo-router";
import { MenuButton } from "../../../src/nav/drawer";
import { stackOptions } from "../../../src/ui/nav";

export default function StudentsLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ title: "Students", headerLeft: () => <MenuButton /> }} />
      <Stack.Screen name="[studentId]" options={{ title: "Student" }} />
      <Stack.Screen name="joining" options={{ title: "Student joining" }} />
      <Stack.Screen name="import" options={{ title: "Import students" }} />
    </Stack>
  );
}
