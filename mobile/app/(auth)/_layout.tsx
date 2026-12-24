import { Redirect, Stack } from "expo-router";
import { useAccess } from "../../src/auth/useAccess";
import { Splash } from "../../src/ui/components";

export default function AuthLayout() {
  const { loading, access } = useAccess();
  if (loading) return <Splash />;
  if (access === "ok") return <Redirect href="/today" />;
  if (access === "partner") return <Redirect href="/trips" />;
  if (access === "unsupported") return <Redirect href="/unsupported" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
