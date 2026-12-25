import { useState } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import type { ManualPassMealOption, ManualPassResponse } from "@aaharvatika/shared";
import { QrMatrix } from "../billing/QrMatrix";
import { describeError } from "../lib/errors";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { Body, Button, Card, EmptyState, ErrorState, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useStudentMess } from "./StudentMess";
import { useIssuePass, usePassOptions } from "./student.queries";

/**
 * The student's QR meal pass for a meal that is open for collection. The kitchen scans it. A pass is a live credential:
 * it is held on this screen only (never saved) and disappears when the screen is left.
 */
export default function StudentPassScreen() {
  const { mess } = useStudentMess();
  const options = usePassOptions(mess.messId);
  const issue = useIssuePass(mess.messId);
  const [pass, setPass] = useState<ManualPassResponse | null>(null);
  if (options.isPending) return <Splash />;
  if (options.isError && !options.data) return <ErrorState title="Could not load your meals" message={describeError(options.error).message} requestId={describeError(options.error).requestId} onRetry={() => void options.refetch()} />;
  const o = options.data!;
  const give = (m: ManualPassMealOption) => issue.mutate({ date: m.date, mealTypeId: m.mealTypeId, replace: m.livePass !== null }, { onSuccess: setPass });
  const err = issue.error ? describeError(issue.error) : null;

  if (pass) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, alignItems: "center" }}>
        <QrMatrix rows={pass.qr.rows} label={`Meal pass for ${pass.mealName}`} size={280} />
        <Text style={{ fontSize: 18, fontWeight: "800", color: colors.charcoal }}>{`${pass.mealName} · ${formatBusinessDate(pass.date)}`}</Text>
        <Text style={{ color: colors.muted }}>{`Valid ${formatTimeIn(pass.validFrom, o.timeZone)} – ${formatTimeIn(pass.validUntil, o.timeZone)}`}</Text>
        <Body tone="muted">Show this to the kitchen. It works once.</Body>
        <Button label="Done" onPress={() => { setPass(null); void options.refetch(); }} />
      </ScrollView>
    );
  }
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={options.isRefetching} onRefresh={() => void options.refetch()} colors={[colors.brand600]} />}>
      {!o.eligible ? <Body>You cannot get a meal pass right now. Ask your mess.</Body> : null}
      {o.eligible && o.meals.length === 0 ? <EmptyState art="emptyPlate" text="No meal is open for collection right now. A pass is available from 30 minutes before a meal until it ends." /> : null}
      {o.eligible
        ? o.meals.map((m) => (
            <Card key={`${m.date}-${m.mealTypeId}`} label={`${m.mealName} pass`}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontWeight: "700", color: colors.charcoal }}>{m.mealName}</Text>
                <Text style={{ color: colors.muted }}>{`${formatTimeIn(m.startsAt, o.timeZone)} – ${formatTimeIn(m.endsAt, o.timeZone)}`}</Text>
                {m.collected ? <Text style={{ color: colors.success600 }}>You have already collected this meal.</Text> : null}
                {m.livePass ? <Text style={{ color: colors.warning700 }}>A pass for this meal is already out. Showing a new one cancels it.</Text> : null}
              </View>
              {!m.collected ? <Button label={m.livePass ? `Replace pass for ${m.mealName}` : `Show pass for ${m.mealName}`} onPress={() => give(m)} busy={issue.isPending} /> : null}
            </Card>
          ))
        : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
    </ScrollView>
  );
}
