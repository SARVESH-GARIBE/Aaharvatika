import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { createTemplateRequestSchema } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ErrorState, Field, Pill, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useArchiveTemplate, useCreateTemplate, useRestoreTemplate, useSetDefaultTemplate, useTemplates } from "./setup.queries";

/** Weekly menus: a grid of weekday × meal. The default one fills days you have not changed by hand. */
export default function TemplatesScreen() {
  const { active } = useActiveMess();
  const router = useRouter();
  const q = useTemplates(active.messId);
  const setDefault = useSetDefaultTemplate(active.messId);
  const archive = useArchiveTemplate(active.messId);
  const restore = useRestoreTemplate(active.messId);
  const [adding, setAdding] = useState(false);
  const err = setDefault.error ?? archive.error ?? restore.error;
  const open = (id: string) => router.push({ pathname: "/menu/template", params: { templateId: id } });
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load templates" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} /> : null}
      {err ? <Body tone="error">{describeError(err).message}</Body> : null}
      <Button label="New weekly template" onPress={() => setAdding(true)} />
      {q.data && q.data.items.length === 0 ? <EmptyState art="emptyPlate" text="No weekly template yet. Create one, fill the week, and make it the default." /> : null}
      {q.data?.items.map((t) => (
        <Card key={t.id} label={`${t.name} template`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal, flexShrink: 1 }}>{t.name}</Text>
            {t.isDefault ? <Pill text="Default" tone="success" /> : t.archived ? <Pill text="Archived" tone="neutral" /> : null}
          </View>
          <Text style={{ color: colors.muted }}>{`${t.mealCount} meals planned`}</Text>
          {t.archived ? (
            <Button label={`Restore ${t.name}`} variant="secondary" onPress={() => restore.mutate(t.id)} busy={restore.isPending} />
          ) : (
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Chip label="Edit week" on={false} accessibilityLabel={`Edit ${t.name}`} onPress={() => open(t.id)} />
              {!t.isDefault ? <Chip label="Make default" on={false} accessibilityLabel={`Make ${t.name} the default`} onPress={() => setDefault.mutate(t.id)} /> : <Chip label="Clear default" on={false} accessibilityLabel="Clear the default template" onPress={() => setDefault.mutate(null)} />}
              <Chip label="Archive" on={false} accessibilityLabel={`Archive ${t.name}`} onPress={() => archive.mutate(t.id)} />
            </View>
          )}
        </Card>
      ))}
      {adding ? <AddSheet messId={active.messId} templates={q.data?.items.filter((t) => !t.archived) ?? []} onCreated={(id) => { setAdding(false); open(id); }} onClose={() => setAdding(false)} /> : null}
    </ScrollView>
  );
}

function AddSheet({ messId, templates, onCreated, onClose }: { messId: string; templates: { id: string; name: string }[]; onCreated: (id: string) => void; onClose: () => void }) {
  const create = useCreateTemplate(messId);
  const [name, setName] = useState("");
  const [copy, setCopy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  function save() {
    const r = createTemplateRequestSchema.safeParse({ name, ...(copy ? { copyFromTemplateId: copy } : {}) });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Enter a name");
    setProblem(null);
    create.mutate(r.data, { onSuccess: (t) => onCreated(t.id) });
  }
  return (
    <Sheet title="New weekly template" onClose={onClose}>
      <Field label="Template name" value={name} onChangeText={setName} autoCapitalize="words" />
      {templates.length > 0 ? (
        <>
          <Text style={{ color: colors.muted }}>Start from an existing template (optional)</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {templates.map((t) => (
              <Chip key={t.id} label={t.name} on={copy === t.id} onPress={() => setCopy(copy === t.id ? null : t.id)} />
            ))}
          </View>
        </>
      ) : null}
      {problem ? <Body tone="error">{problem}</Body> : null}
      {create.error ? <Body tone="error">{describeError(create.error).message}</Body> : null}
      <Button label="Create template" onPress={save} busy={create.isPending} />
    </Sheet>
  );
}
