import { Text, View } from "react-native";
import { ActivityIndicator } from "react-native";
import { describeBillingError } from "./errors";
import { formatPaise } from "../lib/format";
import { Body, Button, Sheet } from "../ui/components";
import { colors } from "../ui/theme";
import { useBillQr } from "./billing.queries";
import { QrMatrix } from "./QrMatrix";

/** Nothing is due: no amount-prefilled QR exists to show, and none is requested. */
function NothingDue({ name, creditPaise }: { name: string; creditPaise: number }) {
  return (
    <View style={{ gap: 6 }} accessibilityLabel="No payment due">
      <Body>{creditPaise > 0 ? `${name} has nothing to pay: the account is ${formatPaise(creditPaise)} in credit.` : `${name} has nothing due.`}</Body>
      <Text style={{ fontSize: 12, color: colors.muted }}>A payment QR is only shown while there is an outstanding balance.</Text>
    </View>
  );
}

/**
 * One student's bill as a UPI QR for the mess's PRIMARY UPI account (the server picks it; the full UPI id only exists
 * inside the QR). The server only makes a QR while money is due, so a zero or credit balance is explained here and
 * never asks for one. Showing or scanning the QR is NOT payment: the bill is paid only when the owner records it.
 */
export function QrSheet({ messId, memberId, studentName, duePaise, creditPaise, onClose }: { messId: string; memberId: string; studentName: string; duePaise: number; creditPaise: number; onClose: () => void }) {
  const owes = duePaise > 0;
  const bill = useBillQr(messId, memberId, owes);
  const d = bill.error ? describeBillingError(bill.error) : null;
  const payment = bill.data?.payment ?? null;
  return (
    <Sheet title="UPI payment" onClose={onClose}>
      {!owes ? <NothingDue name={studentName} creditPaise={creditPaise} /> : null}
      {owes && bill.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {owes && d ? (
        <>
          <Body tone="error">{d.message}</Body>
          {d.requestId ? <Text style={{ fontSize: 12, color: colors.muted }}>Reference: {d.requestId}</Text> : null}
          <Button label="Try again" onPress={() => void bill.refetch()} />
        </>
      ) : null}
      {owes && bill.data ? (
        bill.data.duePaise <= 0 ? (
          // The balance changed since the account was loaded (for example a payment was recorded elsewhere).
          <NothingDue name={bill.data.studentName} creditPaise={0} />
        ) : !payment ? (
          <Body>No usable primary UPI ID is set for this mess, so there is no QR to show. Add or re-enter your UPI ID on the website under Profile & Settings.</Body>
        ) : (
          <View style={{ alignItems: "center", gap: 8 }}>
            <Text style={{ fontSize: 13, color: colors.muted }}>{bill.data.studentName}</Text>
            <Text style={{ fontSize: 28, fontWeight: "700", color: colors.charcoal }}>{formatPaise(bill.data.duePaise)}</Text>
            <QrMatrix rows={payment.qr.rows} label={`UPI QR code to pay ${formatPaise(bill.data.duePaise)}`} />
            <Text style={{ fontSize: 12, color: colors.muted }}>Paid to {payment.upiId}</Text>
            <Text style={{ fontSize: 12, color: colors.muted, textAlign: "center" }}>The bill is not marked paid by itself. When the money is in your account, record the payment.</Text>
          </View>
        )
      ) : null}
      <Button label="Close" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
