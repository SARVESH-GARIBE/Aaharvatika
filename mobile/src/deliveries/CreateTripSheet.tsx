import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { createTripSchema } from "@aaharvatika/shared";
import { shiftDate } from "../attendance/AttendanceScreen";
import { describeError } from "../lib/errors";
import { formatBusinessDate } from "../lib/time";
import { useStudentList } from "../students/students.queries";
import { Body, Button, Chip, Sheet } from "../ui/components";
import { colors } from "../ui/theme";
import { useCreateTrip, usePartners } from "./deliveries.queries";

/**
 * A new delivery run: a partner, a date and the students to deliver to, in the order picked. Only students who chose home
 * delivery can be on a run; the server checks this and names anyone who has not.
 */
export function CreateTripSheet({ messId, today, onClose }: { messId: string; today: string; onClose: () => void }) {
  const partners = usePartners(messId);
  const students = useStudentList(messId, "", "active");
  const create = useCreateTrip(messId);
  const [partnerId, setPartnerId] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [picked, setPicked] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const list = students.data?.pages.flatMap((p) => p.items) ?? [];
  const active = (partners.data?.items ?? []).filter((p) => p.active);
  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  function save() {
    const r = createTripSchema.safeParse({ partnerMemberId: partnerId, serviceDate: date, studentIds: picked });
    if (!r.success) return setProblem(partnerId ? (r.error.issues[0]?.message ?? "Check the trip") : "Choose a delivery partner");
    setProblem(null);
    create.mutate(r.data, { onSuccess: onClose });
  }
  const err = create.error ? describeError(create.error) : null;
  return (
    <Sheet title="New delivery trip" onClose={onClose}>
      <Text style={{ fontWeight: "700", color: colors.charcoal }}>Delivery partner</Text>
      {partners.data && active.length === 0 ? <Body tone="muted">No delivery partner yet. Invite one from the website (Staff).</Body> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {active.map((p) => (
          <Chip key={p.memberId} label={p.name ?? p.email ?? "Partner"} on={partnerId === p.memberId} onPress={() => setPartnerId(p.memberId)} />
        ))}
      </View>
      <Text style={{ fontWeight: "700", color: colors.charcoal }}>Date</Text>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Chip label="‹" on={false} accessibilityLabel="Earlier day" onPress={() => date > today && setDate(shiftDate(date, -1))} />
        <Text style={{ fontWeight: "700", color: colors.charcoal }}>{formatBusinessDate(date)}</Text>
        <Chip label="›" on={false} accessibilityLabel="Later day" onPress={() => setDate(shiftDate(date, 1))} />
      </View>
      <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`Students (${picked.length} picked, in this order)`}</Text>
      <ScrollView style={{ maxHeight: 220 }} contentContainerStyle={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {list.map((s) => {
          const n = picked.indexOf(s.id);
          return <Chip key={s.id} label={n >= 0 ? `${n + 1}. ${s.name}` : s.name} on={n >= 0} accessibilityLabel={`Add ${s.name}`} onPress={() => toggle(s.id)} />;
        })}
      </ScrollView>
      {problem ? <Body tone="error">{problem}</Body> : null}
      {err ? <Body tone="error">{err.message}</Body> : null}
      <Button label="Create trip" onPress={save} busy={create.isPending} />
    </Sheet>
  );
}
