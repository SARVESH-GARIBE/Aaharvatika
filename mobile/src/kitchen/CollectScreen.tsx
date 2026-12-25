import { useCallback, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useKitchenSummary, useCollect } from "./kitchen.queries";
import { checkToken, collectedOutcome, describeScanError, isRepeatScan, notAPassOutcome, type LastScan, type ScanOutcome } from "./scan";
import { Body, Button, Card, Field } from "../ui/components";
import { colors, radius, space } from "../ui/theme";

const TONE = { success: { bg: "#e4f3ec", fg: colors.success600 }, warning: { bg: "#fbf0dc", fg: colors.warning700 }, error: { bg: "#fbe6e3", fg: colors.danger } } as const;

/** Scan a student's meal pass with the camera (or type its code). The server decides; this screen only shows its answer. */
export default function CollectScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const summary = useKitchenSummary();
  const collect = useCollect();
  const [typed, setTyped] = useState("");
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [cameraOn, setCameraOn] = useState(true);
  const inFlight = useRef(false);
  const last = useRef<LastScan | null>(null);
  const tz = summary.data?.timeZone ?? "Asia/Kolkata";

  const send = useCallback(
    (raw: string) => {
      if (inFlight.current) return;
      const check = checkToken(raw);
      if (!check.ok) return check.reason === "EMPTY" ? undefined : setOutcome(notAPassOutcome());
      const now = Date.now();
      if (isRepeatScan(check.token, last.current, now)) return setOutcome({ tone: "warning", title: "Same pass again", text: "That pass was just scanned, so it was not sent again." });
      last.current = { token: check.token, at: now };
      inFlight.current = true;
      collect.mutate(check.token, {
        onSuccess: (res) => setOutcome(collectedOutcome(res, tz)),
        onError: (e) => {
          // No answer at all: the same pass must be scannable again straight away to find out what happened.
          if ((e as { status?: number }).status === 0) last.current = null;
          setOutcome(describeScanError(e, tz));
        },
        onSettled: () => {
          inFlight.current = false;
        },
      });
      setTyped("");
    },
    [collect, tz],
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
      {outcome ? (
        <View accessibilityRole="alert" style={[s.outcome, { backgroundColor: TONE[outcome.tone].bg }]}>
          <Text style={[s.outcomeTitle, { color: TONE[outcome.tone].fg }]}>{outcome.title}</Text>
          {outcome.studentName ? <Text style={s.student}>{outcome.studentName}</Text> : null}
          <Text style={{ color: colors.charcoal }}>{outcome.text}</Text>
        </View>
      ) : null}

      {cameraOn && permission?.granted ? (
        <View style={s.camera}>
          <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={({ data }) => send(data)} />
        </View>
      ) : null}
      {permission && !permission.granted ? (
        <Card title="Camera needed to scan">
          <Body>{permission.canAskAgain ? "Allow the camera to scan meal passes. Photos are never taken or saved." : "Camera access is off. Turn it on for Aaharvatika in the phone's settings, or type the code below."}</Body>
          {permission.canAskAgain ? <Button label="Allow camera" onPress={() => void requestPermission()} /> : null}
        </Card>
      ) : null}
      {permission?.granted ? <Button label={cameraOn ? "Turn camera off" : "Turn camera on"} variant="secondary" onPress={() => setCameraOn((v) => !v)} /> : null}

      <Card title="Type the code instead">
        <Field label="Meal pass code" value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false} spellCheck={false} placeholder="AHV1…" />
        <Button label="Record collection" onPress={() => send(typed)} busy={collect.isPending} disabled={!typed.trim()} />
      </Card>

      <Card title="Collected today">
        {summary.data?.meals.length ? summary.data.meals.map((m) => <Text key={m.mealTypeId} style={{ color: colors.charcoal }}>{`${m.name}: ${m.collected}${m.closed ? " (closed)" : ""}`}</Text>) : <Text style={{ color: colors.muted }}>{summary.isPending ? "Loading…" : "No meals today."}</Text>}
      </Card>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  camera: { height: 280, borderRadius: radius.card, overflow: "hidden", backgroundColor: "#000" },
  outcome: { borderRadius: radius.card, padding: space.lg, gap: 4 },
  outcomeTitle: { fontSize: 18, fontWeight: "800" },
  student: { fontSize: 20, fontWeight: "800", color: colors.charcoal },
});
