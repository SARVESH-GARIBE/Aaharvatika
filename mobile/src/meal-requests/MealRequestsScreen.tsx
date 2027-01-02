import type { MealRequestView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, RefreshControl } from "react-native";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { listMealTypes } from "../notify/notify.api";
import { Body, Button, Card, Chip, ErrorState, Field, MessChips, Pill, SectionTitle, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import { addMealAlternative, decideMealRequest, listMealRequests, retireMealAlternative } from "./meal-requests.api";

const STATUS: Partial<Record<MealRequestView["status"], { label: string; tone: "warning" | "success" | "neutral" }>> = {
  PENDING_APPROVAL: { label: "Waiting for you", tone: "warning" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Not approved", tone: "neutral" },
};

export default function MealRequestsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  return <Requests key={active.messId} messId={active.messId} chips={<MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />} />;
}

function Requests({ messId, chips }: { messId: string; chips: React.ReactNode }) {
  const qc = useQueryClient();
  const key = ["mess", messId, "meal-requests"] as const;
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => listMealRequests(messId, signal), refetchInterval: 60_000 });
  const meals = useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listMealTypes(messId, signal) });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [mealTypeId, setMealTypeId] = useState("");
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const decide = useMutation({ mutationFn: ({ id, approve }: { id: string; approve: boolean }) => decideMealRequest(messId, id, { approve, note: notes[id]?.trim() || null }), onSettled: refresh });
  const add = useMutation({
    mutationFn: () => addMealAlternative(messId, { mealTypeId, name: name.trim(), dailyLimit: limit ? Number(limit) : null }),
    onSuccess: () => {
      setName("");
      setLimit("");
    },
    onSettled: refresh,
  });
  const retire = useMutation({ mutationFn: (id: string) => retireMealAlternative(messId, id), onSettled: refresh });

  if (list.isPending) return <Splash />;
  if (!list.data) {
    const e = describeError(list.error);
    return <ErrorState title="Could not load meal requests" message={e.message} requestId={e.requestId} onRetry={() => void list.refetch()} />;
  }
  const failed = decide.error ?? add.error ?? retire.error;

  return (
    <Page refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      {chips}
      <Body tone="muted">Changes students ask for over WhatsApp. Approving does not charge anything.</Body>
      {failed ? <Body tone="error">{describeError(failed).message}</Body> : null}
      {list.data.requests.length === 0 ? <Body>No student has asked for a change.</Body> : null}
      {list.data.requests.map((r) => (
        <Card key={r.id} title={`${r.studentName}: ${r.request ?? ""}`}>
          <Pill text={STATUS[r.status]?.label ?? r.status} tone={STATUS[r.status]?.tone ?? "neutral"} />
          <Body tone="muted">{`${r.mealName} · ${formatDay(r.date)}${r.kind === "ALTERNATIVE" ? " · pre-approved option" : ""}${r.note ? ` · ${r.note}` : ""}`}</Body>
          {r.status === "PENDING_APPROVAL" ? (
            <>
              <Field label="Note to the student (optional)" maxLength={200} value={notes[r.id] ?? ""} onChangeText={(v) => setNotes((n) => ({ ...n, [r.id]: v }))} />
              <Button label="Approve" onPress={() => decide.mutate({ id: r.id, approve: true })} disabled={decide.isPending} />
              <Button label="Reject" variant="secondary" onPress={() => decide.mutate({ id: r.id, approve: false })} disabled={decide.isPending} />
            </>
          ) : null}
        </Card>
      ))}

      <SectionTitle>Pre-approved options</SectionTitle>
      <Body tone="muted">A student who asks for one of these by name is accepted without asking you.</Body>
      {list.data.alternatives.map((a) => (
        <Card key={a.id}>
          <Body>{`${a.mealName}: ${a.name}${a.dailyLimit ? ` (at most ${a.dailyLimit} a day)` : ""}`}</Body>
          <Button
            label="Stop offering"
            variant="secondary"
            disabled={retire.isPending}
            onPress={() => Alert.alert("Stop offering this?", `${a.mealName}: ${a.name}`, [{ text: "Keep it", style: "cancel" }, { text: "Stop", style: "destructive", onPress: () => retire.mutate(a.id) }])}
          />
        </Card>
      ))}
      <Card title="Add an option">
        <ChipRow>
          {meals.data?.items.filter((t) => !t.archived).map((t) => (
            <Chip key={t.id} label={t.name} on={mealTypeId === t.id} onPress={() => setMealTypeId(t.id)} />
          ))}
        </ChipRow>
        <Field label="Option" maxLength={80} value={name} onChangeText={setName} />
        <Field label="Daily limit (optional)" keyboardType="number-pad" maxLength={4} value={limit} onChangeText={(v) => setLimit(v.replace(/\D/g, ""))} />
        <Button label="Add option" onPress={() => add.mutate()} busy={add.isPending} disabled={!mealTypeId || name.trim().length < 2} />
      </Card>
    </Page>
  );
}
