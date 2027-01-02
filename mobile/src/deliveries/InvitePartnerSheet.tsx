import { useState } from "react";
import { Share, Text } from "react-native";
import { createStaffInvitationSchema } from "@aaharvatika/shared";
import { apiBase } from "../config";
import { describeError } from "../lib/errors";
import { Body, Button, Field, Sheet } from "../ui/components";
import { colors } from "../ui/theme";
import { useInvitePartner } from "./deliveries.queries";
import { invitationUrl, resolveWebBase } from "./invite-link";

/**
 * Invite a delivery partner with a one-time link, shared through the phone's own share sheet (WhatsApp, SMS, copy).
 * The link is shown only here, once: the server keeps only a hash of it.
 */
export function InvitePartnerSheet({ messId, onClose, role = "DELIVERY_PARTNER" }: { messId: string; onClose: () => void; role?: "DELIVERY_PARTNER" | "KITCHEN_STAFF" }) {
  const what = role === "DELIVERY_PARTNER" ? "delivery partner" : "kitchen staff";
  const invite = useInvitePartner(messId);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});

  if (invite.data) {
    const url = invitationUrl(resolveWebBase(process.env.EXPO_PUBLIC_WEB_BASE_URL, apiBase()), invite.data.token);
    const message = `Hi ${invite.variables?.name ?? ""}, you are invited to join our mess as ${what} on Aaharvatika. Open this link, sign in or create an account, and accept: ${url}`;
    return (
      <Sheet title="Invitation ready" onClose={onClose}>
        <Body>{`Send this link to ${invite.variables?.name}. It works once, and it is shown only now.`}</Body>
        <Text selectable style={{ color: colors.charcoal }}>{url}</Text>
        <Button label="Share link" onPress={() => void Share.share({ message })} />
        <Button label="Done" variant="secondary" onPress={onClose} />
      </Sheet>
    );
  }

  function send() {
    const r = createStaffInvitationSchema.safeParse({ name, phone, role });
    if (!r.success) {
      const next: { name?: string; phone?: string } = {};
      for (const issue of r.error.issues) next[issue.path[0] as "name" | "phone"] ??= issue.message;
      return setErrors(next);
    }
    setErrors({});
    invite.mutate(r.data);
  }

  return (
    <Sheet title={`Invite ${what}`} onClose={invite.isPending ? () => {} : onClose}>
      <Body tone="muted">They get a one-time link and create an account on the website if they have none.</Body>
      <Field label="Name" value={name} onChangeText={setName} error={errors.name} />
      <Field label="WhatsApp number" value={phone} onChangeText={setPhone} keyboardType="number-pad" error={errors.phone} />
      {invite.isError ? <Body tone="error">{describeError(invite.error).message}</Body> : null}
      <Button label="Create invitation" onPress={send} busy={invite.isPending} />
    </Sheet>
  );
}
