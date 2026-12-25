import { ActivityIndicator } from "react-native";
import { AddressForm } from "../delivery/AddressForm";
import { useAddress, useSetAddress } from "../deliveries/deliveries.queries";
import { describeError } from "../lib/errors";
import { Body, Sheet } from "../ui/components";
import { colors } from "../ui/theme";

/** A student's delivery address, edited by the owner. */
export function AddressSheet({ messId, studentId, studentName, onClose }: { messId: string; studentId: string; studentName: string; onClose: () => void }) {
  const q = useAddress(messId, studentId);
  const save = useSetAddress(messId, studentId);
  return (
    <Sheet title={`Delivery — ${studentName}`} onClose={onClose}>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data ? <AddressForm initial={q.data} onSave={(input) => save.mutate(input, { onSuccess: onClose })} busy={save.isPending} error={save.error ? describeError(save.error).message : null} useMyLocation={false} /> : null}
    </Sheet>
  );
}
