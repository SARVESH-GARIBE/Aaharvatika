import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import { Body, Button, Card } from "../ui/components";
import { colors } from "../ui/theme";

/** A photo ready to send: JPEG, as base64 text. It lives in memory only and is never saved on the phone. */
export interface PickedImage {
  mimeType: "image/jpeg";
  data: string;
}

/** Base64 text is a third longer than the bytes it carries. */
export const base64Limit = (bytes: number) => Math.ceil(bytes / 3) * 4;

/**
 * Where a photo comes from: the camera (shown here, so the person frames the page) or the phone's gallery. The camera
 * permission is asked only when the camera is opened and only if it has not been granted. The gallery needs none: Android's
 * own picker hands over just the one photo chosen. Nothing is uploaded here; the caller decides what to do with the photo.
 */
export function ImageSource({ hint, maxBytes, onPicked, onCancel, cancelLabel = "Enter by hand" }: { hint: string; maxBytes: number; onPicked: (image: PickedImage) => void; onCancel: () => void; cancelLabel?: string }) {
  const [mode, setMode] = useState<"choose" | "camera">("choose");
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const accept = (data: string | null | undefined) => {
    if (!data) return setProblem("The photo could not be read. Try again.");
    if (data.length > base64Limit(maxBytes)) return setProblem("That photo is too large. Take it from a little further away, or choose a smaller one.");
    onPicked({ mimeType: "image/jpeg", data });
  };

  async function fromGallery() {
    setProblem(null);
    setBusy(true);
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.6, base64: true, allowsEditing: false });
      if (!picked.canceled) accept(picked.assets[0]?.base64);
    } catch {
      setProblem("The gallery could not be opened. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function take() {
    if (busy) return;
    setProblem(null);
    setBusy(true);
    try {
      const shot = await camera.current?.takePictureAsync({ quality: 0.5, base64: true });
      accept(shot?.base64);
    } catch {
      setProblem("The picture could not be taken. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (mode === "camera") {
    if (!permission?.granted) {
      return (
        <Card title="Camera needed">
          <Body>{permission?.canAskAgain === false ? "Camera access is off. Turn it on for Aaharvatika in the phone's settings, or choose a photo from the gallery." : "Allow the camera to take the photo. It is only used for this photo and is not saved."}</Body>
          {permission?.canAskAgain === false ? null : <Button label="Allow camera" onPress={() => void requestPermission()} />}
          <Button label="Choose from gallery" variant="secondary" onPress={() => void fromGallery()} />
          <Button label="Back" variant="secondary" onPress={() => setMode("choose")} />
        </Card>
      );
    }
    return (
      <View style={{ gap: 8 }}>
        <View style={{ height: 360, borderRadius: 16, overflow: "hidden", backgroundColor: "#000" }}>
          <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" />
        </View>
        <Text style={{ fontSize: 13, color: colors.muted }}>{hint}</Text>
        {problem ? <Body tone="error">{problem}</Body> : null}
        <Button label="Take picture" onPress={() => void take()} busy={busy} />
        <Button label="Back" variant="secondary" onPress={() => setMode("choose")} disabled={busy} />
      </View>
    );
  }
  return (
    <Card title="Add a photo">
      <Body tone="muted">{hint}</Body>
      {problem ? <Body tone="error">{problem}</Body> : null}
      <Button label="Take a photo" onPress={() => setMode("camera")} disabled={busy} />
      <Button label="Choose from gallery" variant="secondary" onPress={() => void fromGallery()} busy={busy} />
      <Button label={cancelLabel} variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}
