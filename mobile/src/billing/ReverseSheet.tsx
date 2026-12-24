import { useRef, useState } from "react";
import { Text } from "react-native";
import { reverseEntryRequestSchema } from "@aaharvatika/shared";
import { formatPaise } from "../lib/format";
import { Body, Button, Field, Sheet } from "../ui/components";
import { colors } from "../ui/theme";
import { reverseEntry } from "./billing.api";
import { useBillingMutation } from "./billing.queries";
import { describeBillingError } from "./errors";
import { useIdempotencyKey } from "./idempotency";

interface Props {
  messId: string;
  entryId: string;
  amountPaise: number;
  onClose: () => void;
  onDone: (message: string) => void;
}

/** Reverses a payment exactly once. The ledger is append-only: the original stays, a reversal entry is added, with the reason. */
export function ReverseSheet({ messId, entryId, amountPaise, onClose, onDone }: Props) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const idem = useIdempotencyKey();
  const busy = useRef(false);
  const reverse = useBillingMutation(messId, (v: { reason: string; key: string }) => reverseEntry(messId, entryId, { reason: v.reason }, v.key));
  const described = reverse.error ? describeBillingError(reverse.error) : null;

  function submit() {
    if (busy.current || reverse.isPending) return;
    const r = reverseEntryRequestSchema.safeParse({ reason });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Enter a reason");
    setProblem(null);
    busy.current = true;
    reverse.mutate(
      { reason: r.data.reason, key: idem.keyFor({ entryId, reason: r.data.reason }) },
      {
        onSuccess: () => {
          idem.reset();
          busy.current = false;
          onDone(`Payment of ${formatPaise(amountPaise)} reversed.`);
        },
        onError: () => {
          busy.current = false;
        },
      },
    );
  }

  return (
    <Sheet title="Reverse this payment?" onClose={reverse.isPending ? () => undefined : onClose}>
      <Body>The payment of {formatPaise(amountPaise)} stays in the history and is marked reversed. The student's balance goes back up by that amount. This cannot be undone.</Body>
      <Field label="Reason" value={reason} onChangeText={(v) => (setReason(v), reverse.reset())} error={problem} hint="At least 3 characters. Kept in the audit history." multiline />
      {described ? <Body tone="error">{described.message}</Body> : null}
      {described?.requestId ? <Text style={{ fontSize: 12, color: colors.muted }}>Reference: {described.requestId}</Text> : null}
      <Button label="Reverse payment" onPress={submit} busy={reverse.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={reverse.isPending} />
    </Sheet>
  );
}
