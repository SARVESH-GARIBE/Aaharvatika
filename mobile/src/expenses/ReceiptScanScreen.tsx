import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { EXPENSE_LIMITS, type ReceiptScanResponse } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { ImageSource, type PickedImage } from "../ocr/ImageSource";
import { Body, Button, Card } from "../ui/components";
import { colors, space } from "../ui/theme";
import { ExpenseForm } from "./ExpenseForm";
import { useCreateExpense, useScanReceipt } from "./expenses.queries";
import { formFromDraft, scanHeadline, scanNotes } from "./view";

/**
 * Photograph or choose a receipt, let the server read it, then REVIEW what it read in an editable form. The reading is only
 * a suggestion: no expense exists until the person has looked at every value and pressed Save expense. A poor photo, a
 * partial reading or a failed one all end the same safe way: the form, with whatever could not be read left for them.
 */
export default function ReceiptScanScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const scan = useScanReceipt(active.messId);
  const create = useCreateExpense(active.messId);
  const [photo, setPhoto] = useState<PickedImage | null>(null);
  const [result, setResult] = useState<ReceiptScanResponse | null>(null);
  const [fresh, setFresh] = useState(0);

  function send(image: PickedImage) {
    setPhoto(image);
    scan.mutate(image, { onSuccess: (r) => setResult(r) });
  }
  const again = () => {
    setPhoto(null);
    setResult(null);
    scan.reset();
    setFresh((n) => n + 1);
  };
  const page = { style: { flex: 1, backgroundColor: colors.canvas }, contentContainerStyle: { padding: space.lg, gap: space.md, paddingBottom: space.xxl }, keyboardShouldPersistTaps: "handled" } as const;

  if (result) {
    const head = scanHeadline(result);
    return (
      <ScrollView {...page}>
        <Card title={result.status === "FAILED" ? "Could not read the receipt" : "Check what was read"}>
          <Text style={{ color: head.tone === "error" ? colors.danger : head.tone === "warning" ? colors.warning700 : colors.charcoal }}>{head.text}</Text>
          {result.warnings.map((w) => (
            <Text key={w} style={{ color: colors.muted }}>{`• ${w}`}</Text>
          ))}
        </Card>
        {result.duplicateExpenseId ? (
          <Card title="This photo is already saved">
            <Body>An expense was already saved from this exact photo. Open it, or continue only if this is a different expense.</Body>
            <Button label="Open the saved expense" variant="secondary" onPress={() => router.replace({ pathname: "/expenses/[expenseId]", params: { expenseId: result.duplicateExpenseId! } })} />
          </Card>
        ) : null}
        <Button label="Take the photo again" variant="secondary" onPress={again} />
        <ExpenseForm
          key={result.receiptId}
          initial={formFromDraft(result.draft)}
          notes={scanNotes(result)}
          receiptId={result.receiptId}
          saveLabel="Save expense"
          onCancel={() => router.back()}
          onSave={async (request) => {
            const saved = await create.mutateAsync(request);
            router.replace({ pathname: "/expenses/[expenseId]", params: { expenseId: saved.id } });
          }}
        />
      </ScrollView>
    );
  }

  if (scan.isPending) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, backgroundColor: colors.canvas }}>
        <ActivityIndicator color={colors.brand600} size="large" />
        <Text style={{ color: colors.charcoal, fontWeight: "600" }}>Reading the receipt…</Text>
        <Text style={{ color: colors.muted }}>This can take up to half a minute.</Text>
      </View>
    );
  }

  return (
    <ScrollView {...page}>
      {scan.isError ? (
        <Card title="The receipt was not sent">
          <Body tone="error">{describeError(scan.error).message}</Body>
          {photo ? <Button label="Send the same photo again" onPress={() => send(photo)} /> : null}
        </Card>
      ) : null}
      <ImageSource key={fresh} hint="Lay the receipt flat in good light and fill the frame. Include the vendor, date, items and total." maxBytes={EXPENSE_LIMITS.maxImageBytes} onPicked={send} onCancel={() => router.replace("/expenses/new")} />
    </ScrollView>
  );
}
