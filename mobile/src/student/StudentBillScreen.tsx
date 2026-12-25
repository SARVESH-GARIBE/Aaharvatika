import { Linking, RefreshControl, ScrollView, Text, View } from "react-native";
import { QrMatrix } from "../billing/QrMatrix";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { Body, Button, Card, EmptyState, ErrorState, Pill, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useStudentMess } from "./StudentMess";
import { useBill } from "./student.queries";

const METHOD: Record<string, string> = { CASH: "Cash", UPI: "UPI", BANK_TRANSFER: "Bank transfer", CARD: "Card", CHEQUE: "Cheque", OTHER: "Other" };

/** What the student owes, the UPI QR to pay it, and the payments the owner has recorded. A QR scan is not a payment: the owner records it. */
export default function StudentBillScreen() {
  const { mess } = useStudentMess();
  const bill = useBill(mess.messId);
  if (bill.isPending) return <Splash />;
  if (bill.isError && !bill.data) return <ErrorState title="Could not load your bill" message={describeError(bill.error).message} requestId={describeError(bill.error).requestId} onRetry={() => void bill.refetch()} />;
  const b = bill.data!;
  const pay = b.payment;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={bill.isRefetching} onRefresh={() => void bill.refetch()} colors={[colors.brand600]} />}>
      <Card title="Amount due">
        <Text style={{ fontSize: 32, fontWeight: "700", color: b.duePaise > 0 ? colors.danger : colors.charcoal }}>{formatPaise(b.duePaise)}</Text>
        <Text style={{ color: colors.muted }}>{b.duePaise > 0 ? `to ${b.messName}` : "You have nothing to pay."}</Text>
        {b.duePaise > 0 && !pay ? <Body tone="muted">This mess has not set a UPI ID, so there is no QR. Pay your mess directly.</Body> : null}
        {pay ? (
          <View style={{ alignItems: "center", gap: 8 }}>
            <QrMatrix rows={pay.qr.rows} label={`UPI QR code to pay ${formatPaise(b.duePaise)}`} />
            <Text style={{ fontSize: 12, color: colors.muted }}>{`Paid to ${pay.upiId}`}</Text>
            <Button label="Open my UPI app" onPress={() => void Linking.openURL(pay.uri)} />
            <Text style={{ fontSize: 12, color: colors.muted, textAlign: "center" }}>Your bill is marked paid only when your mess records the payment.</Text>
          </View>
        ) : null}
      </Card>
      <Text style={{ fontSize: 16, fontWeight: "700", color: colors.charcoal }}>Recent payments</Text>
      {b.recentPayments.length === 0 ? <EmptyState art="emptyPlate" text="No payment has been recorded yet." /> : null}
      {b.recentPayments.map((p, i) => (
        <Card key={`${p.receivedOn}-${i}`} label={`Payment ${formatPaise(p.amountPaise)}`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{formatPaise(p.amountPaise)}</Text>
            {p.reversed ? <Pill text="Reversed" tone="danger" /> : null}
          </View>
          <Text style={{ color: colors.muted }}>{`${formatDay(p.receivedOn)} · ${METHOD[p.method] ?? p.method}`}</Text>
        </Card>
      ))}
    </ScrollView>
  );
}
