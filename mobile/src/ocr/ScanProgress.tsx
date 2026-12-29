import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { colors } from "../ui/theme";

/** After this long a reading is slow, and the person is told it is still going rather than left wondering. */
export const SLOW_AFTER_SECONDS = 20;

/**
 * What is happening while a photo is read. The photo is prepared on the phone (done by the time this shows). The send and
 * the reading happen in one request, and the server reports nothing in between, so those are shown as the one step they
 * are rather than as stages that would only be guesses.
 */
export function ScanProgress({ what, onSeconds }: { what: string; onSeconds?: (seconds: number) => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => onSeconds?.(seconds), [seconds, onSeconds]);
  const step = (label: string, state: "done" | "active" | "waiting") => (
    <View key={label} style={{ flexDirection: "row", alignItems: "center", gap: 10 }} accessibilityLabel={`${label}: ${state === "done" ? "done" : state === "active" ? "in progress" : "waiting"}`}>
      {state === "active" ? <ActivityIndicator size="small" color={colors.brand600} /> : <Text style={{ width: 20, textAlign: "center", color: state === "done" ? colors.brand600 : colors.muted }}>{state === "done" ? "✓" : "○"}</Text>}
      <Text style={{ color: state === "waiting" ? colors.muted : colors.charcoal, fontWeight: state === "active" ? "600" : "400" }}>{label}</Text>
    </View>
  );
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14, backgroundColor: colors.canvas, padding: 24 }} accessibilityLiveRegion="polite">
      <View style={{ gap: 10 }}>
        {step(`Preparing ${what}`, "done")}
        {step(`Uploading, reading and extracting details`, "active")}
        {step("Ready for review", "waiting")}
      </View>
      <Text style={{ color: colors.muted }}>{`${seconds} s`}</Text>
      {seconds >= SLOW_AFTER_SECONDS ? <Text style={{ color: colors.muted, textAlign: "center" }}>Still working. A slow connection or a hard-to-read photo takes longer. Nothing is saved until you check it and press Save.</Text> : null}
    </View>
  );
}
