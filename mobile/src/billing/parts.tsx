import { ReactNode } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";
import type { LedgerEntryView, StatementTotals } from "@aaharvatika/shared";
import { describeBillingError } from "./errors";
import { formatDay, formatPaise } from "../lib/format";
import { signedPaise } from "../lib/money";
import { ErrorState, StatTile } from "../ui/components";
import { colors, tabular } from "../ui/theme";
import { ENTRY_LABEL } from "./view";

export const refreshControl = (refreshing: boolean, onRefresh: () => void) => <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.brand600]} />;

export function ErrorCard({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  const d = describeBillingError(error);
  return <ErrorState title={title} message={d.message} requestId={d.requestId} onRetry={onRetry} />;
}

export function Row({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <View style={p.row}>
      <Text style={p.muted}>{label}</Text>
      <Text style={[p.value, strong && { fontSize: 16 }]}>{value}</Text>
    </View>
  );
}

export const StatCard = StatTile;

/** One ledger line: what happened, when, the signed amount (+ owes more, − credit). Reversed entries are struck through. */
export function EntryRow({ entry }: { entry: LedgerEntryView }) {
  return (
    <View style={p.entry}>
      <View style={{ flex: 1 }}>
        <Text style={[p.value, entry.reversedByEntryId ? { textDecorationLine: "line-through", color: colors.muted } : null]}>{ENTRY_LABEL[entry.type]}</Text>
        <Text style={p.muted}>{`${formatDay(entry.postedOn)}${entry.serviceDate ? ` · for ${formatDay(entry.serviceDate)}` : ""}${entry.reversedByEntryId ? " · reversed" : ""}${entry.reason ? ` · ${entry.reason}` : ""}`}</Text>
      </View>
      <Text style={[p.value, tabular, { color: entry.amountPaise > 0 ? colors.danger : colors.success600 }]}>{signedPaise(entry.amountPaise, formatPaise)}</Text>
    </View>
  );
}

export function TotalsRows({ t }: { t: StatementTotals }) {
  return (
    <>
      <Row label="Opening balance" value={formatPaise(t.openingBalancePaise)} />
      <Row label="Fees" value={formatPaise(t.feesPaise)} />
      <Row label="Meal credits" value={formatPaise(t.mealCreditsPaise)} />
      <Row label="Add-on charges" value={formatPaise(t.addonChargesPaise)} />
      <Row label="Payments" value={formatPaise(t.paymentsPaise)} />
      <Row label="Refunds" value={formatPaise(t.refundsPaise)} />
      <Row label="Corrections" value={formatPaise(t.correctionsPaise)} />
      <Row label="Closing balance" value={formatPaise(t.closingBalancePaise)} strong />
    </>
  );
}

export const p = StyleSheet.create({
  muted: { fontSize: 13, color: colors.muted },
  value: { fontSize: 14, fontWeight: "600", color: colors.charcoal },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  entry: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: 8, minHeight: 44 },
});
