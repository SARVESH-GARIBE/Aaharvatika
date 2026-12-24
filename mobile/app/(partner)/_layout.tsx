import { Redirect, Stack } from "expo-router";
import { useAccess } from "../../src/auth/useAccess";
import { Splash } from "../../src/ui/components";
import { stackOptions } from "../../src/ui/nav";

/** The delivery partner's screens. Anyone else is sent where they belong. */
export default function PartnerLayout() {
  const { loading, access } = useAccess();
  if (loading) return <Splash />;
  if (access === "signed-out") return <Redirect href="/login" />;
  if (access === "unsupported") return <Redirect href="/unsupported" />;
  if (access === "ok") return <Redirect href="/today" />;
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="trips" options={{ title: "My deliveries" }} />
      <Stack.Screen name="trip/[tripId]" options={{ title: "Trip" }} />
    </Stack>
  );
}
