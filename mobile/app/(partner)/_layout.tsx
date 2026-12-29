import { Redirect, Stack } from "expo-router";
import { redirectFor } from "../../src/auth/gate";
import { useAccess } from "../../src/auth/useAccess";
import { Splash } from "../../src/ui/components";
import { stackOptions } from "../../src/ui/nav";

/** The delivery partner's screens. Anyone else is sent where they belong. */
export default function PartnerLayout() {
  const { loading, access } = useAccess();
  if (loading) return <Splash />;
  const away = redirectFor(access, "partner");
  if (away) return <Redirect href={away} />;
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="trips" options={{ title: "My deliveries" }} />
      <Stack.Screen name="trip-history" options={{ title: "Past deliveries" }} />
      <Stack.Screen name="trip-alerts" options={{ title: "Notifications" }} />
      <Stack.Screen name="trip/[tripId]" options={{ title: "Trip" }} />
    </Stack>
  );
}
