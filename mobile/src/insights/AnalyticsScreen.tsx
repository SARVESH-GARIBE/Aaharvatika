import { useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { PERMISSIONS, type AnalyticsGranularity, type AnalyticsResponse } from "@aaharvatika/shared";
import { api } from "../api/client";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Card, Chip, MessChips, StatTile } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";

const PERIODS: { label: string; days: number; by?: AnalyticsGranularity }[] = [
  { label: "7 days", days: 7 },
  { label: "1 month", days: 30 },
  { label: "12 months", days: 365, by: "month" },
];
const shiftDay = (date: string, by: number) => new Date(Date.parse(`${date}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const growth = (pct: number | null) => (pct === null ? "" : ` (${pct > 0 ? "+" : ""}${pct}%)`);

/** The same server figures as the website's analytics, as numbers rather than charts. */
export default function AnalyticsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.BILLING_VIEW) && active.messStatus === "ACTIVE";
  const [range, setRange] = useState<{ from?: string; to?: string; granularity?: AnalyticsGranularity }>({});
  const q = useQuery({
    queryKey: ["mess", active.messId, "analytics", range],
    enabled: allowed,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => api<AnalyticsResponse>(`/messes/${encodeURIComponent(active.messId)}/analytics`, { query: { ...range }, signal }),
  });
  const a = q.data;
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {!allowed ? <Body tone="muted">Analytics need an active mess that you manage.</Body> : null}
      {allowed && q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {a ? (
        <>
          <ChipRow>
            {PERIODS.map((p) => {
              const from = shiftDay(a.businessDate, -(p.days - 1));
              return <Chip key={p.label} label={p.label} on={a.range.from === from && a.range.to === a.businessDate} onPress={() => setRange({ from, to: a.businessDate, ...(p.by ? { granularity: p.by } : {}) })} />;
            })}
          </ChipRow>
          <Body tone="muted">{`${formatDay(a.range.from)} to ${formatDay(a.range.to)}`}</Body>
          <ChipRow>
            <StatTile label="Billed (net)" value={formatPaise(a.totals.billedPaise)} />
            <StatTile label="Received" value={formatPaise(a.totals.receivedPaise)} />
            <StatTile label="Dues now" value={formatPaise(a.accounts.duePaise)} />
            <StatTile label="Meals served" value={String(a.totals.mealsServed)} />
            <StatTile label="Active students" value={String(a.students.active)} />
            <StatTile label="New students" value={String(a.totals.newStudents)} />
          </ChipRow>
          <Body tone="muted">{`Against the period before: billed${growth(a.growth.billed) || " –"}, received${growth(a.growth.received) || " –"}, meals${growth(a.growth.mealsServed) || " –"}. ${a.students.onPlanNow} on a meal plan today.`}</Body>
          {a.mealTypes.length ? (
            <Card title="Meals">
              {a.mealTypes.map((m) => (
                <Text key={m.id} style={{ color: colors.charcoal }}>{`${m.name}: ${m.served} served${growth(m.growthPct)}`}</Text>
              ))}
            </Card>
          ) : null}
          {a.accounts.topOwing.length ? (
            <Card title={`${a.accounts.owing} owing`}>
              {a.accounts.topOwing.map((s) => (
                <Text key={s.memberId} style={{ color: colors.charcoal }}>{`${s.studentName}: ${formatPaise(s.balancePaise)}`}</Text>
              ))}
            </Card>
          ) : null}
          <Card title="Breakdown">
            {[...a.buckets].reverse().filter((b) => b.hasData).map((b) => (
              <Text key={b.key} style={{ color: colors.charcoal }}>{`${a.range.granularity === "month" ? b.key : formatDay(b.from)}: billed ${formatPaise(b.billedPaise)}, received ${formatPaise(b.receivedPaise)}, ${b.mealsServed} meals`}</Text>
            ))}
          </Card>
        </>
      ) : null}
    </Page>
  );
}
