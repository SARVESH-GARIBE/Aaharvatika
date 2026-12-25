import { useState } from "react";
import { View } from "react-native";
import * as Location from "expo-location";
import { deliveryAddressSchema, type DeliveryAddressInput, type DeliveryAddressResponse } from "@aaharvatika/shared";
import { Body, Button, Chip, Field } from "../ui/components";

/**
 * A delivery address: pickup at the mess, or home delivery with a full address and (optionally) a map point. The map point
 * is what the map and the arrival estimate use; without it the partner still sees the written address.
 * `useMyLocation` (the student, standing at home) fills the point from the phone's position after the OS permission.
 */
export function AddressForm({ initial, onSave, busy, error, useMyLocation }: { initial: DeliveryAddressResponse; onSave: (input: DeliveryAddressInput) => void; busy: boolean; error: string | null; useMyLocation: boolean }) {
  const [pref, setPref] = useState(initial.preference);
  const [f, setF] = useState({ line1: initial.line1 ?? "", area: initial.area ?? "", landmark: initial.landmark ?? "", city: initial.city ?? "", pinCode: initial.pinCode ?? "", instructions: initial.instructions ?? "", latitude: initial.latitude === null ? "" : String(initial.latitude), longitude: initial.longitude === null ? "" : String(initial.longitude) });
  const [problem, setProblem] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((cur) => ({ ...cur, [k]: v }));
  const num = (v: string) => (v.trim() === "" ? null : Number(v.trim()));

  async function locate() {
    setProblem(null);
    setLocating(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) return setProblem("Location permission was not given. You can allow it in the phone's settings, or type the address only.");
      const here = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setF((cur) => ({ ...cur, latitude: here.coords.latitude.toFixed(6), longitude: here.coords.longitude.toFixed(6) }));
    } catch {
      setProblem("Could not read this phone's position. Check that location is switched on.");
    } finally {
      setLocating(false);
    }
  }

  function submit() {
    const lat = num(f.latitude);
    const lng = num(f.longitude);
    if ((lat !== null && Number.isNaN(lat)) || (lng !== null && Number.isNaN(lng))) return setProblem("Latitude and longitude must be numbers");
    const r = deliveryAddressSchema.safeParse({ preference: pref, line1: f.line1, area: f.area, landmark: f.landmark, city: f.city, pinCode: f.pinCode.trim() || null, instructions: f.instructions, latitude: lat, longitude: lng });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the address");
    setProblem(null);
    onSave(r.data);
  }

  return (
    <>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Chip label="Pick up at the mess" on={pref === "MESS_PICKUP"} onPress={() => setPref("MESS_PICKUP")} />
        <Chip label="Home delivery" on={pref === "HOME_DELIVERY"} onPress={() => setPref("HOME_DELIVERY")} />
      </View>
      {pref === "HOME_DELIVERY" ? (
        <>
          <Field label="Flat / room / address line" value={f.line1} onChangeText={set("line1")} />
          <Field label="Area" value={f.area} onChangeText={set("area")} />
          <Field label="Landmark" value={f.landmark} onChangeText={set("landmark")} />
          <Field label="City" value={f.city} onChangeText={set("city")} />
          <Field label="PIN code" value={f.pinCode} onChangeText={set("pinCode")} keyboardType="number-pad" maxLength={6} />
          <Field label="Delivery instructions" value={f.instructions} onChangeText={set("instructions")} />
          <Field label="Latitude" hint="Optional. Both latitude and longitude, or neither." value={f.latitude} onChangeText={set("latitude")} keyboardType="numbers-and-punctuation" />
          <Field label="Longitude" value={f.longitude} onChangeText={set("longitude")} keyboardType="numbers-and-punctuation" />
          {useMyLocation ? <Button label="Use my location here" variant="secondary" onPress={() => void locate()} busy={locating} /> : null}
          <Body tone="muted">{f.latitude && f.longitude ? "A map point is set for this address." : "No map point yet: the map and arrival estimate need one."}</Body>
        </>
      ) : null}
      {problem ? <Body tone="error">{problem}</Body> : null}
      {error ? <Body tone="error">{error}</Body> : null}
      <Button label="Save address" onPress={submit} busy={busy} />
    </>
  );
}
