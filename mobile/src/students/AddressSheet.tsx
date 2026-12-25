import { useState } from "react";
import { deliveryAddressSchema, type DeliveryAddressResponse } from "@aaharvatika/shared";
import { useAddress, useSetAddress } from "../deliveries/deliveries.queries";
import { describeError } from "../lib/errors";
import { Body, Button, Chip, Field, Sheet } from "../ui/components";
import { ActivityIndicator, View } from "react-native";
import { colors } from "../ui/theme";

/** A student's delivery address: pickup at the mess, or home delivery with a full address. */
export function AddressSheet({ messId, studentId, studentName, onClose }: { messId: string; studentId: string; studentName: string; onClose: () => void }) {
  const q = useAddress(messId, studentId);
  return (
    <Sheet title={`Delivery — ${studentName}`} onClose={onClose}>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data ? <Form messId={messId} studentId={studentId} initial={q.data} onClose={onClose} /> : null}
    </Sheet>
  );
}

function Form({ messId, studentId, initial, onClose }: { messId: string; studentId: string; initial: DeliveryAddressResponse; onClose: () => void }) {
  const [pref, setPref] = useState(initial.preference);
  const [f, setF] = useState({ line1: initial.line1 ?? "", area: initial.area ?? "", landmark: initial.landmark ?? "", city: initial.city ?? "", pinCode: initial.pinCode ?? "", instructions: initial.instructions ?? "" });
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSetAddress(messId, studentId);
  const set = (k: keyof typeof f) => (v: string) => setF((cur) => ({ ...cur, [k]: v }));
  function submit() {
    const r = deliveryAddressSchema.safeParse({ preference: pref, ...f, pinCode: f.pinCode.trim() || null, latitude: initial.latitude, longitude: initial.longitude });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the address");
    setProblem(null);
    save.mutate(r.data, { onSuccess: onClose });
  }
  return (
    <>
      <View style={{ flexDirection: "row", gap: 8 }}>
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
          <Body tone="muted">{initial.latitude !== null ? "A map point is saved for this address." : "No map point is saved, so the map and arrival estimate need the student's own address link (from the website)."}</Body>
        </>
      ) : null}
      {problem ? <Body tone="error">{problem}</Body> : null}
      {save.error ? <Body tone="error">{describeError(save.error).message}</Body> : null}
      <Button label="Save address" onPress={submit} busy={save.isPending} />
    </>
  );
}
