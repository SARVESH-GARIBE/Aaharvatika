import { upiIdSchema, type UpiAccountView, type UpiSettingsResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";
import { api } from "../api/client";
import { QrMatrix } from "../billing/QrMatrix";
import { describeError } from "../lib/errors";
import { Body, Button, Card, Field, Pill, Sheet } from "../ui/components";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/billing/upi`;
const account = (messId: string, id: string) => `${base(messId)}/accounts/${encodeURIComponent(id)}`;
const nameOf = (a: UpiAccountView) => a.upiId ?? "Unreadable UPI ID";

/** The mess's UPI accounts. Students' QR codes pay the primary one; the server only ever sends the IDs masked. */
export function UpiSettings({ messId }: { messId: string }) {
  const qc = useQueryClient();
  const key = ["mess", messId, "upi"] as const;
  const settings = useQuery({ queryKey: key, queryFn: ({ signal }) => api<UpiSettingsResponse>(base(messId), { signal }) });
  const [form, setForm] = useState<{ account: UpiAccountView | null } | null>(null);
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (run: () => Promise<UpiSettingsResponse>) => run(),
    onSuccess: (next) => {
      qc.setQueryData(key, next);
      setForm(null);
    },
  });

  if (settings.isPending) return <Card title="UPI payments"><Body tone="muted">Loading…</Body></Card>;
  if (!settings.data) {
    return (
      <Card title="UPI payments">
        <Body tone="error">{describeError(settings.error).message}</Body>
        <Button label="Try again" variant="secondary" onPress={() => void settings.refetch()} />
      </Card>
    );
  }
  const { accounts, payment } = settings.data;
  const show = (a: UpiAccountView | null) => {
    change.reset();
    setValue("");
    setInvalid(null);
    setForm({ account: a });
  };
  function submit() {
    const parsed = upiIdSchema.safeParse(value);
    setInvalid(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Enter a valid UPI ID"));
    if (!parsed.success) return;
    const a = form!.account;
    change.mutate(() => (a ? api<UpiSettingsResponse>(account(messId, a.id), { method: "PUT", body: { upiId: parsed.data } }) : api<UpiSettingsResponse>(`${base(messId)}/accounts`, { method: "POST", body: { upiId: parsed.data } })));
  }
  const ask = (title: string, message: string, confirm: string, run: () => Promise<UpiSettingsResponse>) =>
    Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: confirm, style: "destructive", onPress: () => change.mutate(run) }]);

  return (
    <Card title="UPI payments">
      {accounts.length === 0 ? <Body tone="muted">No UPI ID added yet.</Body> : null}
      {accounts.map((a) => (
        <Card key={a.id} label={nameOf(a)}>
          <Body>{nameOf(a)}</Body>
          {a.primary ? <Pill text="Primary" tone="success" /> : null}
          {!a.primary && a.upiId !== null ? (
            <Button label="Make primary" variant="secondary" onPress={() => ask("Change the primary UPI ID?", `New payment QR codes, including ones opened from links you already sent, will pay ${nameOf(a)}.`, "Make primary", () => api<UpiSettingsResponse>(`${account(messId, a.id)}/primary`, { method: "POST", body: {} }))} />
          ) : null}
          <Button label="Edit" variant="secondary" onPress={() => show(a)} />
          <Button label="Remove" variant="danger" disabled={a.primary && accounts.length > 1} onPress={() => ask("Remove this UPI ID?", `${nameOf(a)} will be removed.${a.primary ? " Students will no longer see a payment QR code." : ""}`, "Remove", () => api<UpiSettingsResponse>(account(messId, a.id), { method: "DELETE" }))} />
        </Card>
      ))}
      {change.isError && !form ? <Body tone="error">{describeError(change.error).message}</Body> : null}
      <Button label={accounts.length === 0 ? "Add UPI ID" : "Add another UPI ID"} variant="secondary" onPress={() => show(null)} />
      {payment ? (
        <>
          <QrMatrix rows={payment.qr.rows} label={`UPI QR code for ${payment.upiId}`} />
          <Body tone="muted">{`Students pay ${payment.upiId}. Scan it once with your own UPI app and confirm it shows your name.`}</Body>
        </>
      ) : null}
      {form ? (
        <Sheet title={form.account ? `New UPI ID for ${nameOf(form.account)}` : "Add UPI ID"} onClose={change.isPending ? () => {} : () => setForm(null)}>
          <Field label="UPI ID" hint="Check it carefully. We can only check that it looks like a UPI ID, not that it is yours." error={invalid} autoCapitalize="none" autoCorrect={false} placeholder="name@okbank" value={value} onChangeText={setValue} />
          {change.isError ? <Body tone="error">{describeError(change.error).message}</Body> : null}
          <Button label="Save UPI ID" busy={change.isPending} onPress={submit} />
          <Button label="Cancel" variant="secondary" onPress={() => setForm(null)} disabled={change.isPending} />
        </Sheet>
      ) : null}
    </Card>
  );
}
