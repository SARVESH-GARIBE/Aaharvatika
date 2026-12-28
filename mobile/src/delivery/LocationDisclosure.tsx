import { StyleSheet, Text, View } from "react-native";
import { Body, Button, Sheet } from "../ui/components";
import { colors, space, type as t } from "../ui/theme";
import { BatteryGuide } from "./BatteryGuide";
import { DISCLOSURE, DISCLOSURE_SECTIONS } from "./disclosure";

/**
 * Shown before Android's own location prompt. Choosing "Continue" is what leads to the permission request; "Not now"
 * asks for nothing and starts nothing. The battery tips come after, because they matter only once sharing is on.
 */
export function LocationDisclosure({ onContinue, onCancel }: { onContinue: () => void; onCancel: () => void }) {
  return (
    <Sheet title={DISCLOSURE.title} onClose={onCancel}>
      {DISCLOSURE_SECTIONS.map((x) => (
        <View key={x.heading} style={s.block}>
          <Text style={s.heading}>{x.heading}</Text>
          <Body>{x.body}</Body>
        </View>
      ))}
      <BatteryGuide />
      <Body tone="muted">Next, Android will ask for location. For sharing with the screen off, choose "Allow all the time".</Body>
      <Button label="Continue" onPress={onContinue} />
      <Button label="Not now" variant="secondary" onPress={onCancel} />
    </Sheet>
  );
}

const s = StyleSheet.create({
  block: { gap: space.xs },
  heading: { ...t.label, color: colors.charcoal },
});
