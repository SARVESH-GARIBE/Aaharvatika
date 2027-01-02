import { MAX_ANNOUNCEMENT_LENGTH, RECIPIENT_GROUPS, WHATSAPP_MESSAGE_STATUSES, type AnnouncementKind, type AnnouncementPreviewResponse, type PreviewAnnouncementRequest, type RecipientGroup, type WhatsAppMessageStatus } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, RefreshControl, ScrollView, Text } from "react-native";
import { ApiError } from "../api/client";
import { createClosure } from "../closures/closures.api";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { localDate, newClientId } from "../lib/id";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, Field, MessChips, SectionTitle } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import { listAnnouncements, listMealTypes, previewAnnouncement, sendAnnouncement } from "./notify.api";

const KINDS: Record<AnnouncementKind, string> = { MEAL_UPDATE: "Meal update", FOOD_SHORTAGE: "Food shortage", MEAL_CANCELLED: "Meal cancelled", ALTERNATIVE_MEAL: "Alternative meal", GENERAL: "General" };

/** Why a group is not (or is) sent, shown under its names. */
const EXPLAIN: Partial<Record<RecipientGroup, string>> = {
  NO_PLAN: "Not sent: they have no meal plan on this date.",
  NOT_ENTITLED: "Not sent: their plan does not cover this meal on this weekday.",
  REVIEW: "A collection was recorded and then cancelled.",
  NO_WHATSAPP: "Not sent: they have not confirmed WhatsApp.",
  MEAL_CANCELLED: "Not sent: the meal is closed.",
};
const GROUPS: Record<RecipientGroup, string> = {
  SEND: "Will receive it",
  REVIEW: "Needs review",
  COLLECTED: "Already collected",
  SKIPPED: "Skipped this meal",
  NOT_ENTITLED: "Plan does not include this meal",
  NO_PLAN: "No meal plan on this date",
  MEAL_CANCELLED: "Meal closed",
  OPTED_OUT: "Opted out of WhatsApp",
  NO_WHATSAPP: "No confirmed WhatsApp",
};
const DELIVERY: Record<WhatsAppMessageStatus, string> = { QUEUED: "Waiting to send", SENDING: "Sending", SENT: "Sent (not yet confirmed delivered)", DELIVERED: "Delivered", READ: "Read", FAILED: "Failed", UNCERTAIN: "Delivery unknown (not resent)", CANCELLED: "Not sent", TEMPLATE_REQUIRED: "Template required (not sent)" };

/** Write → see exactly who gets it → confirm. The server recomputes the list and refuses a stale confirmation. */
export default function NotifyScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  return <Notify key={active.messId} messId={active.messId} chips={<MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />} />;
}

function Notify({ messId, chips }: { messId: string; chips: React.ReactNode }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<AnnouncementKind>("MEAL_UPDATE");
  const [date, setDate] = useState(localDate());
  const [mealTypeId, setMealTypeId] = useState("");
  const [message, setMessage] = useState("");
  const [includeReview, setIncludeReview] = useState(false);
  const [allConfirmed, setAllConfirmed] = useState(false);
  // The preview belongs to exactly what was typed then; any change throws it away.
  const [preview, setPreview] = useState<{ data: AnnouncementPreviewResponse; spec: PreviewAnnouncementRequest; requestId: string } | null>(null);
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPreview(null);
  };

  const meals = useQuery({ queryKey: ["mess", messId, "meal-types", "notify"], queryFn: ({ signal }) => listMealTypes(messId, signal) });
  const historyKey = ["mess", messId, "announcements"] as const;
  const history = useQuery({ queryKey: historyKey, queryFn: ({ signal }) => listAnnouncements(messId, signal), refetchInterval: 30_000 });

  const general = kind === "GENERAL";
  const spec: PreviewAnnouncementRequest = { kind, date: general ? null : date.trim(), mealTypeId: general ? null : mealTypeId, message: message.trim(), includeReview };
  const complete = message.trim().length >= 5 && (general || (/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) && mealTypeId !== ""));

  const check = useMutation({
    mutationFn: (s: PreviewAnnouncementRequest) => previewAnnouncement(messId, s),
    onSuccess: (data, s) => {
      setAllConfirmed(false);
      setPreview({ data, spec: s, requestId: newClientId() });
    },
  });
  const send = useMutation({
    mutationFn: (p: NonNullable<typeof preview>) => sendAnnouncement(messId, { ...p.spec, confirmAllStudents: allConfirmed, digest: p.data.digest, requestId: p.requestId, shortageReportId: null }),
    onSuccess: (a) => {
      setPreview(null);
      setMessage("");
      Alert.alert("Queued", `${a.targetCount} message(s) queued.`);
    },
    // A stale list must be looked at again before anything can be sent.
    onError: () => setPreview(null),
    onSettled: () => qc.invalidateQueries({ queryKey: historyKey }),
  });
  // The real closure, through the same service as the Closures screen: planned while it can be, else an emergency.
  const close = useMutation({
    mutationFn: async (s: PreviewAnnouncementRequest) => {
      const body = { date: s.date!, wholeDay: false, mealTypeIds: [s.mealTypeId!], reason: s.message.slice(0, 300) };
      try {
        return await createClosure(messId, { ...body, kind: "HOLIDAY" });
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== "CLOSURE_TOO_LATE") throw err;
        return createClosure(messId, { ...body, kind: "EMERGENCY" });
      }
    },
    onSuccess: (_r, s) => {
      Alert.alert("Meal closed", "Students have not been told yet.");
      check.mutate(s);
    },
  });

  const sending = preview ? preview.data.counts.SEND + (preview.spec.includeReview ? preview.data.counts.REVIEW : 0) : 0;
  const needsAll = !!preview && !preview.data.plansConfigured && preview.spec.kind !== "GENERAL";
  const failed = check.error ?? send.error ?? close.error;

  function askSend() {
    const p = preview!;
    const warning = p.spec.kind === "MEAL_CANCELLED" && !p.data.mealClosed ? "\n\nThe meal is not closed. Students can still collect it." : "";
    Alert.alert(`Send to ${sending} student(s)?`, `${p.data.messageText}\n\nThis cannot be undone.${warning}`, [
      { text: "Cancel", style: "cancel" },
      { text: "Send", onPress: () => send.mutate(p) },
    ]);
  }
  function askClose() {
    Alert.alert("Close this meal?", "Nobody can collect this meal after it is closed. While the menu is still open this is a planned closure; after it locks it is an emergency closure with no closure credit. Your message is used as the reason.", [
      { text: "Cancel", style: "cancel" },
      { text: "Close meal", style: "destructive", onPress: () => close.mutate(preview!.spec) },
    ]);
  }

  return (
    <Page refreshControl={<RefreshControl refreshing={history.isRefetching} onRefresh={() => void history.refetch()} colors={[colors.brand600]} />}>
      {chips}
      <Card title="Write a notification">
        <ChipRow>
          {(Object.keys(KINDS) as AnnouncementKind[]).map((k) => (
            <Chip key={k} label={KINDS[k]} on={kind === k} onPress={() => edit(setKind)(k)} />
          ))}
        </ChipRow>
        {general ? null : (
          <>
            <ChipRow>
              <Chip label="Today" on={date === localDate()} onPress={() => edit(setDate)(localDate())} />
              <Chip label="Tomorrow" on={date === localDate(1)} onPress={() => edit(setDate)(localDate(1))} />
            </ChipRow>
            <Field label="Date" hint="YYYY-MM-DD" value={date} onChangeText={edit(setDate)} />
            <ChipRow>
              {meals.data?.items.filter((t) => !t.archived).map((t) => (
                <Chip key={t.id} label={t.name} on={mealTypeId === t.id} onPress={() => edit(setMealTypeId)(t.id)} />
              ))}
            </ChipRow>
          </>
        )}
        <Field label="Message" multiline maxLength={MAX_ANNOUNCEMENT_LENGTH} value={message} onChangeText={edit(setMessage)} />
        <ChipRow>
          <Chip label="Include “Needs review” students" on={includeReview} onPress={() => edit(setIncludeReview)(!includeReview)} />
        </ChipRow>
        {failed ? <Body tone="error">{describeError(failed).message}</Body> : null}
        <Button label="Preview recipients" onPress={() => check.mutate(spec)} busy={check.isPending} disabled={!complete} />
      </Card>

      {preview ? (
        <Card title={`${sending} of ${preview.data.activeStudents} active students will receive this.`}>
          <Body>{preview.data.messageText}</Body>
          {preview.data.warnings.map((w) => (
            <Body key={w} tone="error">{w}</Body>
          ))}
          {preview.spec.kind === "MEAL_CANCELLED" ? (
            preview.data.mealClosed ? <Body tone="muted">This meal is closed. This message only tells students.</Body> : <Button label="Close this meal" variant="danger" onPress={askClose} busy={close.isPending} />
          ) : null}
          {needsAll ? (
            <ChipRow>
              <Chip label={`No meal plans set up: send to every active student (${sending})`} on={allConfirmed} onPress={() => setAllConfirmed(!allConfirmed)} />
            </ChipRow>
          ) : null}
          {!preview.data.deliveryEnabled ? <Body tone="error">WhatsApp is not connected. The messages will wait and nothing is sent yet.</Body> : null}
          {RECIPIENT_GROUPS.filter((g) => preview.data.counts[g] > 0).map((g) => (
            <Text key={g} style={{ color: colors.charcoal }}>
              <Text style={{ fontWeight: "700" }}>{`${GROUPS[g]}: ${preview.data.counts[g]}`}</Text>
              {EXPLAIN[g] ? `\n${EXPLAIN[g]}` : ""}
              {`\n${preview.data.students.filter((s) => s.group === g).map((s) => s.studentName).join(", ")}`}
            </Text>
          ))}
          <Button label={`Send to ${sending}`} onPress={askSend} busy={send.isPending} disabled={sending === 0 || (needsAll && !allConfirmed)} />
        </Card>
      ) : null}

      <SectionTitle>Sent</SectionTitle>
      {history.isError ? <Body tone="error">{describeError(history.error).message}</Body> : null}
      {history.data && history.data.items.length === 0 ? <Body tone="muted">Nothing has been sent yet.</Body> : null}
      {history.data?.items.map((a) => (
        <Card key={a.id} title={`${KINDS[a.kind]}${a.mealName && a.date ? ` · ${a.mealName}, ${formatDay(a.date)}` : ""}`}>
          <Body>{a.message}</Body>
          <Body tone="muted">{`${a.targetCount} of ${a.activeStudents} students · by ${a.sentByName}`}</Body>
          <Body tone="muted">{WHATSAPP_MESSAGE_STATUSES.filter((s) => a.deliveries[s] > 0).map((s) => `${DELIVERY[s]}: ${a.deliveries[s]}`).join(" · ")}</Body>
        </Card>
      ))}
    </Page>
  );
}
