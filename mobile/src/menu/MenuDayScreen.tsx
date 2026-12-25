import { useState } from "react";
import { ActivityIndicator, Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { setOverrideRequestSchema, type MenuDayMealView, type PreviewResponse } from "@aaharvatika/shared";
import { shiftDate } from "../attendance/AttendanceScreen";
import { describeError } from "../lib/errors";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { useMessToday } from "../today/today.queries";
import { Body, Button, Card, Chip, ErrorState, Field, MessChips, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { itemsText, parseItems } from "./items";
import { useClearOverride, useMenuDay, usePreviewDay, usePublishDay, useSetOverride, useWithdrawDay } from "./menuedit.queries";

const STATUS: Record<string, string> = { NEW: "New menu", CHANGED: "Changed", UNCHANGED: "No change", EMPTY: "Nothing planned", CLOSED: "Closed day", LOCKED: "Too late to change", NO_WINDOW: "No service time set" };

/** One date's menu: change what each meal serves, then publish it (or take it back). Students see only what is published. */
export default function MenuDayScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const businessDate = useMessToday(active.messId).data?.businessDate ?? null;
  const [picked, setDate] = useState<string | null>(null);
  const shown = picked ?? businessDate;
  const day = useMenuDay(active.messId, shown);
  const [editing, setEditing] = useState<MenuDayMealView | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const set = useSetOverride(active.messId, shown ?? "");
  const clear = useClearOverride(active.messId, shown ?? "");
  const withdraw = useWithdrawDay(active.messId, shown ?? "");
  const previewM = usePreviewDay(active.messId, shown ?? "");

  const d = day.data;
  const today = d?.businessDate ?? null;
  const err = set.error ?? clear.error ?? withdraw.error ?? previewM.error;

  const askWithdraw = () => Alert.alert("Take this day's menu back?", "Students will no longer see it. Meals that are too close to service cannot be withdrawn.", [{ text: "Cancel", style: "cancel" }, { text: "Withdraw", style: "destructive", onPress: () => withdraw.mutate() }]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={day.isRefetching} onRefresh={() => void day.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={(id) => { setDate(null); setActiveId(id); }} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
        <Chip label="‹ Previous" on={false} accessibilityLabel="Previous day" onPress={() => shown && setDate(shiftDate(shown, -1))} />
        <Text style={{ flex: 1, textAlign: "center", fontWeight: "700", color: colors.charcoal }}>{shown ? formatBusinessDate(shown) : "…"}</Text>
        <Chip label="Next ›" on={false} accessibilityLabel="Next day" onPress={() => shown && setDate(shiftDate(shown, 1))} />
      </View>
      {day.isPending && shown !== null ? <ActivityIndicator color={colors.brand600} /> : null}
      {day.isError && !d ? <ErrorState title="Could not load this day" message={describeError(day.error).message} requestId={describeError(day.error).requestId} onRetry={() => void day.refetch()} /> : null}
      {d && !d.template ? <Body tone="muted">No default template is set, so a day shows only what you type here.</Body> : null}
      {err ? <Body tone="error">{describeError(err).message}</Body> : null}
      {d?.meals.map((m) => (
        <Card key={m.mealTypeId} label={`${m.name} menu`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{m.name}</Text>
            {m.current?.state === "PUBLISHED" ? <Pill text={m.pendingChanges ? `Published v${m.current.version} · changes not published` : `Published v${m.current.version}`} tone={m.pendingChanges ? "warning" : "success"} /> : <Pill text="Not published" tone="neutral" />}
          </View>
          {m.service ? <Text style={{ color: colors.muted }}>{`${formatTimeIn(m.service.startsAt, d.timeZone)} – ${formatTimeIn(m.service.endsAt, d.timeZone)}`}</Text> : <Text style={{ color: colors.muted }}>No service time set for this day</Text>}
          {m.override?.kind === "NOT_SERVED" ? <Text style={{ color: colors.danger }}>Not served on this day</Text> : m.resolved ? m.resolved.items.map((i) => <Text key={i.name} style={{ color: colors.charcoal }}>{`• ${i.name}`}</Text>) : <Text style={{ color: colors.muted }}>Nothing planned</Text>}
          {m.override ? <Text style={{ color: colors.muted }}>Changed for this day only</Text> : null}
          {m.editable ? (
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Chip label="Edit items" on={false} accessibilityLabel={`Edit ${m.name}`} onPress={() => setEditing(m)} />
              {m.override?.kind !== "NOT_SERVED" ? <Chip label="Not served" on={false} accessibilityLabel={`${m.name} not served`} onPress={() => void notServed(m)} /> : null}
              {m.override ? <Chip label="Back to template" on={false} accessibilityLabel={`${m.name} back to template`} onPress={() => clear.mutate(m.mealTypeId)} /> : null}
            </View>
          ) : <Text style={{ color: colors.muted }}>Locked: this meal is too close to service or over.</Text>}
        </Card>
      ))}
      {d ? (
        <>
          <Button label="Review and publish" onPress={() => previewM.mutate(d.template?.id ?? null, { onSuccess: setPreview })} busy={previewM.isPending} disabled={!today || (shown ?? "") < today} />
          <Button label="Withdraw this day's menu" variant="secondary" onPress={askWithdraw} busy={withdraw.isPending} disabled={!today || (shown ?? "") < today} />
          {withdraw.data ? <Body>{withdraw.data.withdrawn.length ? `${withdraw.data.withdrawn.length} meal(s) withdrawn.` : "Nothing could be withdrawn."}</Body> : null}
        </>
      ) : null}
      {editing && shown ? <EditSheet messId={active.messId} date={shown} meal={editing} onClose={() => setEditing(null)} /> : null}
      {preview && shown && d ? <PublishSheet messId={active.messId} date={shown} templateId={d.template?.id ?? null} preview={preview} onClose={() => setPreview(null)} /> : null}
    </ScrollView>
  );

  function notServed(m: MenuDayMealView) {
    Alert.alert(`${m.name} is not served?`, "Students will see no meal for it on this day once you publish.", [{ text: "Cancel", style: "cancel" }, { text: "Not served", onPress: () => set.mutate({ mealTypeId: m.mealTypeId, body: { kind: "NOT_SERVED" } }) }]);
  }
}

function EditSheet({ messId, date, meal, onClose }: { messId: string; date: string; meal: MenuDayMealView; onClose: () => void }) {
  const base = meal.resolved ?? meal.templateMeal ?? { note: null, items: [] };
  const [text, setText] = useState(itemsText(base.items));
  const [note, setNote] = useState(base.note ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const set = useSetOverride(messId, date);
  function save() {
    const r = setOverrideRequestSchema.safeParse({ kind: "CONTENT", note, items: parseItems(text, base.items) });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the items");
    setProblem(null);
    set.mutate({ mealTypeId: meal.mealTypeId, body: r.data }, { onSuccess: onClose });
  }
  return (
    <Sheet title={`${meal.name} on this day`} onClose={onClose}>
      <Field label="Items" hint="One item per line." value={text} onChangeText={setText} multiline style={{ minHeight: 140, textAlignVertical: "top" }} />
      <Field label="Note for students" value={note} onChangeText={setNote} />
      {problem ? <Body tone="error">{problem}</Body> : null}
      {set.error ? <Body tone="error">{describeError(set.error).message}</Body> : null}
      <Button label="Save for this day" onPress={save} busy={set.isPending} />
    </Sheet>
  );
}

function PublishSheet({ messId, date, templateId, preview, onClose }: { messId: string; date: string; templateId: string | null; preview: PreviewResponse; onClose: () => void }) {
  const publish = usePublishDay(messId, date);
  const meals = preview.days.flatMap((x) => x.meals);
  const publishable = meals.some((m) => m.status === "NEW" || m.status === "CHANGED");
  return (
    <Sheet title="Publish this day's menu" onClose={onClose}>
      {publish.data ? (
        <>
          <Body>{publish.data.created.length ? `Published ${publish.data.created.length} meal(s). Students can see them now.` : "Nothing needed publishing."}</Body>
          <Button label="Done" onPress={onClose} />
        </>
      ) : (
        <>
          {meals.map((m) => (
            <View key={m.mealTypeId} style={{ gap: 2 }}>
              <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`${m.name} — ${STATUS[m.status] ?? m.status}`}</Text>
              {m.items.map((i) => <Text key={i.name} style={{ color: colors.charcoal }}>{`• ${i.name}`}</Text>)}
            </View>
          ))}
          {publish.error ? <Body tone="error">{describeError(publish.error).message}</Body> : null}
          <Button label="Publish" onPress={() => publish.mutate({ templateId, digest: preview.digest })} busy={publish.isPending} disabled={!publishable} />
          {!publishable ? <Body tone="muted">There is nothing new to publish.</Body> : null}
          <Button label="Cancel" variant="secondary" onPress={onClose} />
        </>
      )}
    </Sheet>
  );
}
