import type { ReactNode } from "react";
import { ScrollView, View, type RefreshControlProps } from "react-native";
import type { ReactElement } from "react";
import { colors, space } from "./theme";

/** The usual scrolling screen: padded cards on the canvas. */
export function Page({ children, refreshControl }: { children: ReactNode; refreshControl?: ReactElement<RefreshControlProps> }) {
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled" {...(refreshControl ? { refreshControl } : {})}>
      {children}
    </ScrollView>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>{children}</View>;
}
