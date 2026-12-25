import { Redirect, Stack } from "expo-router";
import { redirectFor } from "../../src/auth/gate";
import { useAccess } from "../../src/auth/useAccess";
import { Splash } from "../../src/ui/components";

export default function AuthLayout() {
  const { loading, access } = useAccess();
  if (loading) return <Splash />;
  const away = redirectFor(access, "signed-out");
  if (away) return <Redirect href={away} />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
