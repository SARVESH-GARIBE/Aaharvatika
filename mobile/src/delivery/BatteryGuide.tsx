import { StyleSheet, Text, View } from "react-native";
import { Body } from "../ui/components";
import { colors, space, type as t } from "../ui/theme";
import { batteryGuidance, phoneMaker } from "./battery-guidance";

/** The steps that stop this phone's battery manager from ending location sharing, worded for the phone's own maker. */
export function BatteryGuide() {
  const battery = batteryGuidance(phoneMaker());
  return (
    <View style={s.block}>
      <Text style={s.heading}>{`Keep it working on ${battery.maker}`}</Text>
      {battery.steps.map((step, i) => (
        <Body key={i} tone="muted">{`${i + 1}. ${step}`}</Body>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  block: { gap: space.xs },
  heading: { ...t.label, color: colors.charcoal },
});
