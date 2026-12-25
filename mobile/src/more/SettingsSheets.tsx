import { useState } from "react";
import { ScrollView } from "react-native";
import { changePasswordSchema, MAHARASHTRA_CITIES, updateProfileSchema, type MessResponse } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { Body, Button, Chip, Field, Sheet } from "../ui/components";
import { useChangePassword, useSetCity, useUpdateProfile } from "./more.queries";

export function EditNameSheet({ current, onClose }: { current: string; onClose: () => void }) {
  const [name, setName] = useState(current);
  const [problem, setProblem] = useState<string | null>(null);
  const m = useUpdateProfile();
  function save() {
    const r = updateProfileSchema.safeParse({ name });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Enter a name");
    setProblem(null);
    m.mutate(r.data, { onSuccess: onClose });
  }
  return (
    <Sheet title="Change your name" onClose={onClose}>
      <Field label="Name" value={name} onChangeText={setName} autoCapitalize="words" />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {m.error ? <Body tone="error">{describeError(m.error).message}</Body> : null}
      <Button label="Save name" onPress={save} busy={m.isPending} />
    </Sheet>
  );
}

export function ChangePasswordSheet({ onClose }: { onClose: () => void }) {
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const m = useChangePassword();
  function save() {
    const r = changePasswordSchema.safeParse({ currentPassword, newPassword });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the passwords");
    setProblem(null);
    m.mutate(r.data);
  }
  return (
    <Sheet title="Change your password" onClose={onClose}>
      {m.isSuccess ? (
        <>
          <Body>Your password was changed. Other devices were signed out.</Body>
          <Button label="Done" onPress={onClose} />
        </>
      ) : (
        <>
          <Field label="Current password" value={currentPassword} onChangeText={setCurrent} reveal autoCapitalize="none" autoCorrect={false} />
          <Field label="New password" value={newPassword} onChangeText={setNew} reveal autoCapitalize="none" autoCorrect={false} />
          {problem ? <Body tone="error">{problem}</Body> : null}
          {m.error ? <Body tone="error">{describeError(m.error).message}</Body> : null}
          <Button label="Change password" onPress={save} busy={m.isPending} />
        </>
      )}
    </Sheet>
  );
}

export function CitySheet({ mess, onClose }: { mess: MessResponse; onClose: () => void }) {
  const m = useSetCity(mess.id);
  return (
    <Sheet title="Choose your city" onClose={onClose}>
      <Body tone="muted">Used for the weather and holiday notices. Messes run in Maharashtra only.</Body>
      {m.error ? <Body tone="error">{describeError(m.error).message}</Body> : null}
      <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {MAHARASHTRA_CITIES.map((c) => (
          <Chip key={c} label={c} on={mess.city === c} onPress={() => m.mutate({ city: c }, { onSuccess: onClose })} />
        ))}
      </ScrollView>
    </Sheet>
  );
}
