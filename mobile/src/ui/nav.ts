import type { ComponentProps } from "react";
import type { Stack } from "expo-router";
import { colors } from "./theme";

type StackOptions = NonNullable<ComponentProps<typeof Stack>["screenOptions"]>;

/** One look for every stack header: white bar, no hairline shadow, terracotta back arrow, bold charcoal title. */
export const stackOptions: Extract<StackOptions, object> = {
  headerStyle: { backgroundColor: colors.surface },
  headerShadowVisible: false,
  headerTitleStyle: { color: colors.charcoal, fontWeight: "700", fontSize: 18 },
  headerTintColor: colors.brand600,
  contentStyle: { backgroundColor: colors.canvas },
  animation: "slide_from_right",
};
