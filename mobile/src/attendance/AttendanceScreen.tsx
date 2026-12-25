import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { ATTENDANCE_STATUSES, correctAttendanceSchema, type AttendanceRecordView, type AttendanceStatus } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatBusinessDate } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, MessChips, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useCorrect, useDay, useMark, useMonth } from "./attendance.queries";

export const STATUS_LABEL: Record<AttendanceStatus, string> = { PRESENT: "Present", ABSENT: "Absent", ON_LEAVE: "On leave" };
const TONE = { PRESENT: "success", ABSENT: "danger", ON_LEAVE: "warning" } as const;

/** "YYYY-MM-DD" shifted by whole days, on the calendar only (no time zone maths). */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export default function AttendanceScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const [date, setDate] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState<AttendanceRecordView | null>(null);
  const day = useDay(active.messId, date);
  const month = useMonth(active.messId, date ? date.slice(0, 7) : null);
  const mark = useMark(active.messId);
  const shown = day.data?.date ?? date;
  const today = day.data?.businessDate;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.canvas }}
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }}
      refreshControl={<RefreshControl refreshing={day.isRefetching} onRefresh={() => void Promise.all([day.refetch(), month.refetch()])} colors={[colors.brand600]} />}
    >
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
        <Chip label="‹ Previous" on={false} accessibilityLabel="Previous day" onPress={() => shown && setDate(shiftDate(shown, -1))} />
        <Text style={{ flex: 1, textAlign: "center", fontWeight: "700", color: colors.charcoal }}>{shown ? formatBusinessDate(shown) : "…"}</Text>
        <Chip label="Next ›" on={false} accessibilityLabel="Next day" onPress={() => shown && today && shown < today && setDate(shiftDate(shown, 1))} />
      </View>
      {day.isPending ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.brand600} /> : null}
      {day.isError && !day.data ? <ErrorState title="Could not load attendance" message={describeError(day.error).message} requestId={describeError(day.error).requestId} onRetry={() => void day.refetch()} /> : null}
      {mark.isError ? <Body tone="error">{describeError(mark.error).message}</Body> : null}
      {day.data && day.data.staff.length === 0 ? <EmptyState art="emptyPlate" text="No kitchen staff yet. Invite staff from the website to track their attendance." /> : null}
      {day.data?.staff.map((s) => (
        <Card key={s.memberId} label={s.name}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontSize: 16, fontWeight: "700", color: colors.charcoal }}>{s.name}</Text>
            {s.record ? <Pill text={STATUS_LABEL[s.record.status] + (s.record.corrected ? " (corrected)" : "")} tone={TONE[s.record.status]} /> : <Pill text="Not marked" tone="neutral" />}
          </View>
          {s.record ? (
            <Button label="Correct" variant="secondary" onPress={() => setCorrecting(s.record)} />
          ) : (
            <View style={{ flexDirection: "row", gap: space.sm, flexWrap: "wrap" }}>
              {ATTENDANCE_STATUSES.map((st) => (
                <Chip key={st} label={STATUS_LABEL[st]} on={false} accessibilityLabel={`Mark ${s.name} ${STATUS_LABEL[st]}`} onPress={() => shown && mark.mutate({ date: shown, memberId: s.memberId, status: st })} />
              ))}
            </View>
          )}
        </Card>
      ))}
      {month.data && month.data.summary.length > 0 ? (
        <Card title={`This month (${month.data.month})`}>
          {month.data.summary.map((m) => (
            <Text key={m.memberId} style={{ color: colors.charcoal }}>{`${m.name}: ${m.present} present · ${m.absent} absent · ${m.onLeave} on leave`}</Text>
          ))}
        </Card>
      ) : null}
      {correcting ? <CorrectSheet messId={active.messId} record={correcting} onClose={() => setCorrecting(null)} /> : null}
    </ScrollView>
  );
}

function CorrectSheet({ messId, record, onClose }: { messId: string; record: AttendanceRecordView; onClose: () => void }) {
  const [status, setStatus] = useState<AttendanceStatus>(record.status);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const correct = useCorrect(messId);
  function submit() {
    const r = correctAttendanceSchema.safeParse({ status, reason });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the details");
    setProblem(null);
    correct.mutate({ recordId: record.id, body: r.data }, { onSuccess: onClose });
  }
  const err = correct.error ? describeError(correct.error) : null;
  return (
    <Sheet title={`Correct ${record.name}`} onClose={onClose}>
      <View style={{ flexDirection: "row", gap: space.sm, flexWrap: "wrap" }}>
        {ATTENDANCE_STATUSES.map((st) => (
          <Chip key={st} label={STATUS_LABEL[st]} on={status === st} accessibilityLabel={`Set ${STATUS_LABEL[st]}`} onPress={() => setStatus(st)} />
        ))}
      </View>
      <Field label="Reason for the correction" value={reason} onChangeText={setReason} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label="Save correction" onPress={submit} busy={correct.isPending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
