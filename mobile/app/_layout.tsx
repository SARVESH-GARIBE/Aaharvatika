import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { Stack, type ErrorBoundaryProps } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
// Defines the background location task. It must be loaded whenever the app starts, even headless.
import "../src/delivery/tracking-task";
import { createQueryClient } from "../src/query-client";
import { Body, BrandMark, Button, Card, Illustration, Screen, Title } from "../src/ui/components";

export default function RootLayout() {
  const [client] = useState(createQueryClient);
  // Pause auto-refresh while the app is in the background; refetch stale data when it returns.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => focusManager.setFocused(state === "active"));
    return () => sub.remove();
  }, []);
  return (
    <QueryClientProvider client={client}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "#faf4e6" }, animation: "fade" }} />
      </SafeAreaProvider>
    </QueryClientProvider>
  );
}

/**
 * What the owner sees if a screen crashes while rendering. Deliberately generic: no error text, stack or request
 * details reach the screen of a release build (they would mean nothing to the owner and may mention internals).
 */
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <Screen>
      <BrandMark />
      <Card>
        <Illustration name="cookingPot" width={140} />
        <Title>Something went wrong</Title>
        <Body tone="muted">The app hit an unexpected problem. Your data is safe. Try again, and if it keeps happening, close and reopen the app.</Body>
        <Button label="Try again" onPress={() => void retry()} />
      </Card>
    </Screen>
  );
}
