import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { EXPENSE_LIMITS, type PaymentScanResponse } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { Body, Button, Card } from "../ui/components";
import { colors } from "../ui/theme";
import { scanPaymentProof } from "./billing.api";

const MAX_BASE64 = Math.ceil(EXPENSE_LIMITS.maxImageBytes / 3) * 4;

/**
 * Take a picture of a payment proof (a UPI screenshot on another phone, a bank slip) to prefill the payment form.
 * The camera permission is asked for only when this opens, and only if it has not been granted. The picture lives in
 * memory just long enough to be sent (and to be sent again after a network failure); it is never saved to the phone,
 * and the server does not keep it. Nothing is recorded: the owner checks the form and records the payment as usual.
 */
export function PaymentProofCamera({ messId, onResult, onCancel }: { messId: string; onResult: (r: PaymentScanResponse) => void; onCancel: () => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [picture, setPicture] = useState<string | null>(null); // base64, kept only for a retry
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function send(data: string) {
    setBusy(true);
    setProblem(null);
    try {
      const result = await scanPaymentProof(messId, { mimeType: "image/jpeg", data });
      setPicture(null);
      onResult(result);
    } catch (err) {
      setPicture(data); // a dropped connection: offer to send the same picture again
      setProblem(describeError(err).message);
    } finally {
      setBusy(false);
    }
  }

  async function take() {
    if (busy) return;
    setProblem(null);
    try {
      const shot = await camera.current?.takePictureAsync({ quality: 0.5, base64: true });
      if (!shot?.base64) return setProblem("The picture could not be taken. Try again.");
      if (shot.base64.length > MAX_BASE64) return setProblem("The picture is too large. Hold the phone a little further away and try again.");
      await send(shot.base64);
    } catch {
      setProblem("The picture could not be taken. Try again.");
    }
  }

  if (!permission?.granted) {
    return (
      <Card title="Camera needed">
        <Body>{permission?.canAskAgain === false ? "Camera access is off. Turn it on for Aaharvatika in the phone's settings, or enter the payment by hand." : "Allow the camera to take a picture of the payment. It is only used for this picture and is not saved."}</Body>
        {permission?.canAskAgain === false ? null : <Button label="Allow camera" onPress={() => void requestPermission()} />}
        <Button label="Enter by hand" variant="secondary" onPress={onCancel} />
      </Card>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={{ height: 320, borderRadius: 16, overflow: "hidden", backgroundColor: "#000" }}>
        <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" />
      </View>
      <Text style={{ fontSize: 13, color: colors.muted }}>Fill the frame with the payment screen or slip, in good light.</Text>
      {problem ? <Body tone="error">{problem}</Body> : null}
      {picture ? <Button label="Send the picture again" onPress={() => void send(picture)} busy={busy} /> : <Button label="Take picture" onPress={() => void take()} busy={busy} />}
      <Button label="Enter by hand" variant="secondary" onPress={onCancel} disabled={busy} />
    </View>
  );
}
