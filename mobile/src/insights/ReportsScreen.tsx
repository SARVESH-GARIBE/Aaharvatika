import { useState } from "react";
import { ActivityIndicator, Share } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { PERMISSIONS, type MonthlyReportResponse } from "@aaharvatika/shared";
import { api } from "../api/client";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";
import { localDate } from "../lib/id";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, EmptyState, MessChips, Pill, StatTile } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";

const shift = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
export const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });

/** One month's total bill and total collection, final once the billing month is closed. */
export default function ReportsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.BILLING_VIEW);
  const [month, setMonth] = useState(() => localDate().slice(0, 7));
  const q = useQuery({
    queryKey: ["mess", active.messId, "reports", "monthly", month],
    enabled: allowed,
    queryFn: ({ signal }) => api<MonthlyReportResponse>(`/messes/${encodeURIComponent(active.messId)}/reports/monthly`, { query: { month }, signal }),
  });
  const b = q.data?.billing;
  const t = b?.totals;
  const billed = t ? t.feesPaise + t.addonChargesPaise + t.mealCreditsPaise + t.correctionsPaise : 0;
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {!allowed ? <Body tone="muted">Your role cannot see reports.</Body> : null}
      <Card title={monthName(month)}>
        <ChipRow>
          <Button label="Previous month" variant="secondary" onPress={() => setMonth(shift(month, -1))} />
          <Button label="Next month" variant="secondary" onPress={() => setMonth(shift(month, 1))} />
        </ChipRow>
      </Card>
      {allowed && q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data && !b ? <EmptyState text={`No billing for ${monthName(month)}.`} /> : null}
      {b && t ? (
        <>
          <ChipRow>
            <StatTile label="Total bill" value={formatPaise(billed)} />
            <StatTile label="Total collection" value={formatPaise(-t.paymentsPaise)} />
          </ChipRow>
          <Pill text={b.basis === "FROZEN" ? "Final" : "Provisional: month still open"} tone={b.basis === "FROZEN" ? "success" : "neutral"} />
          <Button label="Share summary" variant="secondary" onPress={() => void Share.share({ message: `${active.messName}, ${monthName(month)}: billed ${formatPaise(billed)}, collected ${formatPaise(-t.paymentsPaise)}.` })} />
        </>
      ) : null}
    </Page>
  );
}
