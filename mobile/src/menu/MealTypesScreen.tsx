import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { createMealTypeRequestSchema, serviceWindowRequestSchema, type MealTypeResponse } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, ErrorState, Field, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useArchiveMealType, useCreateMealType, useMealTypes, useRenameMealType, useReorderMealTypes, useRestoreMealType, useSetWindow } from "./setup.queries";

/** Breakfast, lunch, dinner and any meal of your own: names, order and the times each is served. */
export default function MealTypesScreen() {
  const { active } = useActiveMess();
  const q = useMealTypes(active.messId);
  const archive = useArchiveMealType(active.messId);
  const restore = useRestoreMealType(active.messId);
  const reorder = useReorderMealTypes(active.messId);
  const [sheet, setSheet] = useState<{ kind: "add" } | { kind: "rename" | "times"; item: MealTypeResponse } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const all = q.data?.items ?? [];
  const live = all.filter((m) => !m.archived);
  const shown = showArchived ? all : live;
  const err = archive.error ?? restore.error ?? reorder.error;

  const move = (id: string, by: -1 | 1) => {
    const ids = live.map((m) => m.id);
    const i = ids.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    reorder.mutate(ids);
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load meal types" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} /> : null}
      {q.data ? <Text style={{ color: colors.muted }}>{`Times are in ${q.data.timeZone}. Students see a meal only once it has times.`}</Text> : null}
      {err ? <Body tone="error">{describeError(err).message}</Body> : null}
      <Button label="Add a meal" onPress={() => setSheet({ kind: "add" })} />
      <View style={{ flexDirection: "row" }}>
        <Chip label={showArchived ? "Hide archived" : "Show archived"} on={showArchived} onPress={() => setShowArchived((v) => !v)} />
      </View>
      {shown.map((m) => (
        <Card key={m.id} label={`${m.name} meal`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal, flexShrink: 1 }}>{m.name}</Text>
            {m.archived ? <Pill text="Archived" tone="neutral" /> : null}
          </View>
          <Text style={{ color: m.currentWindow ? colors.charcoal : colors.warning700 }}>{m.currentWindow ? `Served ${m.currentWindow.startsAt} – ${m.currentWindow.endsAt}` : "No service time set"}</Text>
          {m.upcomingWindows.map((u) => (
            <Text key={u.id} style={{ color: colors.muted }}>{`From ${u.effectiveFrom}: ${u.startsAt} – ${u.endsAt}`}</Text>
          ))}
          {m.archived ? (
            <Button label={`Restore ${m.name}`} variant="secondary" onPress={() => restore.mutate(m.id)} busy={restore.isPending} />
          ) : (
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Chip label="Times" on={false} accessibilityLabel={`${m.name} times`} onPress={() => setSheet({ kind: "times", item: m })} />
              <Chip label="Rename" on={false} accessibilityLabel={`Rename ${m.name}`} onPress={() => setSheet({ kind: "rename", item: m })} />
              <Chip label="Up" on={false} accessibilityLabel={`Move ${m.name} up`} onPress={() => move(m.id, -1)} />
              <Chip label="Down" on={false} accessibilityLabel={`Move ${m.name} down`} onPress={() => move(m.id, 1)} />
              <Chip label="Archive" on={false} accessibilityLabel={`Archive ${m.name}`} onPress={() => archive.mutate(m.id)} />
            </View>
          )}
        </Card>
      ))}
      {sheet?.kind === "add" ? <NameSheet messId={active.messId} onClose={() => setSheet(null)} /> : null}
      {sheet?.kind === "rename" ? <NameSheet messId={active.messId} item={sheet.item} onClose={() => setSheet(null)} /> : null}
      {sheet?.kind === "times" && q.data ? <TimesSheet messId={active.messId} item={sheet.item} today={q.data.businessDate} onClose={() => setSheet(null)} /> : null}
    </ScrollView>
  );
}

function NameSheet({ messId, item, onClose }: { messId: string; item?: MealTypeResponse; onClose: () => void }) {
  const create = useCreateMealType(messId);
  const rename = useRenameMealType(messId);
  const [name, setName] = useState(item?.name ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const busy = create.isPending || rename.isPending;
  const error = create.error ?? rename.error;
  function save() {
    const r = createMealTypeRequestSchema.safeParse({ name });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Enter a name");
    setProblem(null);
    if (item) rename.mutate({ id: item.id, name: r.data.name }, { onSuccess: onClose });
    else create.mutate(r.data.name, { onSuccess: onClose });
  }
  return (
    <Sheet title={item ? "Rename meal" : "Add a meal"} onClose={onClose}>
      <Field label="Name" value={name} onChangeText={setName} autoCapitalize="words" />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {error ? <Body tone="error">{describeError(error).message}</Body> : null}
      <Button label={item ? "Save name" : "Add meal"} onPress={save} busy={busy} />
    </Sheet>
  );
}

function TimesSheet({ messId, item, today, onClose }: { messId: string; item: MealTypeResponse; today: string; onClose: () => void }) {
  const set = useSetWindow(messId);
  const [startsAt, setStart] = useState(item.currentWindow?.startsAt ?? "");
  const [endsAt, setEnd] = useState(item.currentWindow?.endsAt ?? "");
  const [effectiveFrom, setFrom] = useState(today);
  const [problem, setProblem] = useState<string | null>(null);
  function save() {
    const r = serviceWindowRequestSchema.safeParse({ startsAt, endsAt, effectiveFrom });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the times");
    setProblem(null);
    set.mutate({ id: item.id, body: r.data }, { onSuccess: onClose });
  }
  return (
    <Sheet title={`${item.name}: service times`} onClose={onClose}>
      <Field label="Starts at" hint="24-hour, like 12:30" value={startsAt} onChangeText={setStart} keyboardType="numbers-and-punctuation" />
      <Field label="Ends at" hint="24-hour, like 14:30" value={endsAt} onChangeText={setEnd} keyboardType="numbers-and-punctuation" />
      <Field label="Applies from" hint="YYYY-MM-DD. Earlier days keep their old times." value={effectiveFrom} onChangeText={setFrom} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {set.error ? <Body tone="error">{describeError(set.error).message}</Body> : null}
      <Button label="Save times" onPress={save} busy={set.isPending} />
    </Sheet>
  );
}
