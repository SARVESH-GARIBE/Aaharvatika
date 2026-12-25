import { ActivityIndicator, ScrollView } from "react-native";
import { AddressForm } from "../delivery/AddressForm";
import { describeError } from "../lib/errors";
import { Body, Card, ErrorState } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useStudentMess } from "./StudentMess";
import { useOwnAddress, useSaveOwnAddress } from "./student.queries";

/** Where the student wants their meals: pickup, or home delivery with the address and a map point (best set while at home). */
export default function StudentAddressScreen() {
  const { mess } = useStudentMess();
  const q = useOwnAddress(mess.messId);
  const save = useSaveOwnAddress(mess.messId);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load your address" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <Card title="Delivery address">
          <Body tone="muted">Your mess uses this to plan home delivery. Standing at home and tapping “Use my location here” lets the map and arrival estimate find you.</Body>
          <AddressForm initial={q.data} onSave={(input) => save.mutate(input)} busy={save.isPending} error={save.error ? describeError(save.error).message : null} useMyLocation />
          {save.isSuccess ? <Body>Saved.</Body> : null}
        </Card>
      ) : null}
    </ScrollView>
  );
}
