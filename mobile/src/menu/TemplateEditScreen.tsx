import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { saveTemplateRequestSchema, type MenuItemResponse, type TemplateResponse } from "@aaharvatika/shared";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, ErrorState, Field, Sheet, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { itemsText, parseItems } from "./items";
import { useMealTypes, useSaveTemplate, useTemplate } from "./setup.queries";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Cell = { note: string | null; items: MenuItemResponse[] };
const cellKey = (weekday: number, mealTypeId: string) => `${weekday}:${mealTypeId}`;

function toDraft(t: TemplateResponse): Record<string, Cell> {
  const d: Record<string, Cell> = {};
  for (const m of t.meals) if (!m.mealTypeArchived) d[cellKey(m.weekday, m.mealTypeId)] = { note: m.note, items: m.items };
  return d;
}

/** One weekly template: pick a weekday, set each meal's items, then save the whole week (the server checks nobody else changed it). */
export default function TemplateEditScreen() {
  const { active } = useActiveMess();
  const { templateId = "" } = useLocalSearchParams<{ templateId: string }>();
  const tpl = useTemplate(active.messId, templateId);
  const types = useMealTypes(active.messId);
  const save = useSaveTemplate(active.messId, templateId);
  const [draft, setDraft] = useState<Record<string, Cell> | null>(null);
  const [name, setName] = useState("");
  const [day, setDay] = useState(1);
  const [editing, setEditing] = useState<{ mealTypeId: string; mealName: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (tpl.data && draft === null) {
      setDraft(toDraft(tpl.data));
      setName(tpl.data.name);
    }
  }, [tpl.data, draft]);

  if (tpl.isPending || types.isPending) return <Splash />;
  if ((tpl.isError && !tpl.data) || (types.isError && !types.data)) return <ErrorState title="Could not load this template" message={describeError(tpl.error ?? types.error).message} requestId={describeError(tpl.error ?? types.error).requestId} onRetry={() => { void tpl.refetch(); void types.refetch(); }} />;
  if (!draft || !tpl.data) return <Splash />;
  const live = (types.data?.items ?? []).filter((m) => !m.archived);
  const conflict = save.error instanceof ApiError && save.error.status === 409;

  function submit() {
    const meals = Object.entries(draft!).map(([k, c]) => {
      const [weekday, mealTypeId] = k.split(":");
      return { weekday: Number(weekday), mealTypeId, note: c.note, items: c.items };
    });
    const r = saveTemplateRequestSchema.safeParse({ expectedRevision: tpl.data!.revision, name, description: tpl.data!.description, meals });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the template");
    setProblem(null);
    setSaved(false);
    save.mutate(r.data, { onSuccess: (t) => { setDraft(toDraft(t)); setName(t.name); setSaved(true); void tpl.refetch(); } });
  }
  const reload = () => { setDraft(null); setSaved(false); save.reset(); void tpl.refetch(); };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={tpl.isRefetching} onRefresh={reload} colors={[colors.brand600]} />}>
      <Field label="Template name" value={name} onChangeText={setName} autoCapitalize="words" />
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        {DAYS.map((d, i) => (
          <Chip key={d} label={d} on={day === i + 1} accessibilityLabel={`Day ${d}`} onPress={() => setDay(i + 1)} />
        ))}
      </View>
      {live.length === 0 ? <Body tone="muted">Add a meal first (Menu → Meals), then plan it here.</Body> : null}
      {live.map((m) => {
        const cell = draft[cellKey(day, m.id)];
        return (
          <Card key={m.id} label={`${DAYS[day - 1]} ${m.name}`}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{m.name}</Text>
            {cell ? cell.items.map((i) => <Text key={i.name} style={{ color: colors.charcoal }}>{`• ${i.name}`}</Text>) : <Text style={{ color: colors.muted }}>Nothing planned</Text>}
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Chip label={cell ? "Edit" : "Plan this meal"} on={false} accessibilityLabel={`Edit ${m.name} on ${DAYS[day - 1]}`} onPress={() => setEditing({ mealTypeId: m.id, mealName: m.name })} />
              {cell ? <Chip label="Clear" on={false} accessibilityLabel={`Clear ${m.name} on ${DAYS[day - 1]}`} onPress={() => setDraft((d) => { const n = { ...d! }; delete n[cellKey(day, m.id)]; return n; })} /> : null}
            </View>
          </Card>
        );
      })}
      {problem ? <Body tone="error">{problem}</Body> : null}
      {conflict ? (
        <>
          <Body tone="error">This template was changed somewhere else since you opened it. Reload to see the latest, then make your change again.</Body>
          <Button label="Reload" variant="secondary" onPress={reload} />
        </>
      ) : save.error ? <Body tone="error">{describeError(save.error).message}</Body> : null}
      {saved ? <Body>Saved.</Body> : null}
      <Button label="Save template" onPress={submit} busy={save.isPending} />
      {editing ? <CellSheet title={`${DAYS[day - 1]} · ${editing.mealName}`} cell={draft[cellKey(day, editing.mealTypeId)] ?? null} onClose={() => setEditing(null)} onSave={(c) => { setDraft((d) => ({ ...d!, [cellKey(day, editing.mealTypeId)]: c })); setSaved(false); setEditing(null); }} /> : null}
    </ScrollView>
  );
}

function CellSheet({ title, cell, onSave, onClose }: { title: string; cell: Cell | null; onSave: (c: Cell) => void; onClose: () => void }) {
  const [text, setText] = useState(cell ? itemsText(cell.items) : "");
  const [note, setNote] = useState(cell?.note ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  function ok() {
    const items = parseItems(text, cell?.items ?? []);
    if (items.length === 0) return setProblem("Add at least one item");
    if (new Set(items.map((i) => i.name.toLocaleLowerCase("en"))).size !== items.length) return setProblem("This item is listed twice");
    onSave({ note: note.trim() || null, items });
  }
  return (
    <Sheet title={title} onClose={onClose}>
      <Field label="Items" hint="One item per line." value={text} onChangeText={setText} multiline style={{ minHeight: 140, textAlignVertical: "top" }} />
      <Field label="Note for students" value={note} onChangeText={setNote} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      <Button label="Use these items" onPress={ok} />
    </Sheet>
  );
}
