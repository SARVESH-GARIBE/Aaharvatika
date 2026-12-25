import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text } from "react-native";
import type { ShortageView } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, EmptyState, ErrorState, MessChips, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { ShortageCard } from "./ShortageList";
import { useDecideShortage, useOwnerShortages, useShortageRecipients } from "./shortages.queries";

const REASON = { NO_WHATSAPP: "No WhatsApp", OPTED_OUT: "Opted out", DELIVERY_OFF: "Messages are off", FAILED: "Message failed", UNCERTAIN: "Delivery uncertain", TEMPLATE_REQUIRED: "Needs a template", NOT_SENT: "Not sent" } as const;

/** Shortages kitchen staff reported today: tell students on WhatsApp, or dismiss. A notice goes only to students still expecting the meal. */
export default function OwnerShortagesScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const list = useOwnerShortages(active.messId);
  const decide = useDecideShortage(active.messId);
  const [recipients, setRecipients] = useState<ShortageView | null>(null);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {list.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {list.isError && !list.data ? <ErrorState title="Could not load shortages" message={describeError(list.error).message} requestId={describeError(list.error).requestId} onRetry={() => void list.refetch()} /> : null}
      {list.data && !list.data.deliveryEnabled ? <Body tone="muted">WhatsApp messages are not switched on, so students cannot be told from here. Tell them in person.</Body> : null}
      {decide.error ? <Body tone="error">{describeError(decide.error).message}</Body> : null}
      {list.data?.items.length === 0 ? <EmptyState art="emptyPlate" text="The kitchen has not reported any shortage today." /> : null}
      {list.data?.items.map((i) => (
        <ShortageCard key={i.id} item={i} timeZone={list.data!.timeZone}>
          {i.status === "REPORTED" ? (
            <>
              <Button label="Tell students on WhatsApp" onPress={() => decide.mutate({ id: i.id, action: "authorize" })} busy={decide.isPending} disabled={!list.data!.deliveryEnabled} />
              <Button label="Dismiss" variant="secondary" onPress={() => decide.mutate({ id: i.id, action: "dismiss" })} busy={decide.isPending} />
            </>
          ) : null}
          {i.status === "AUTHORIZED" ? <Button label="Who still needs telling" variant="secondary" onPress={() => setRecipients(i)} /> : null}
        </ShortageCard>
      ))}
      {recipients ? <RecipientsSheet messId={active.messId} item={recipients} onClose={() => setRecipients(null)} /> : null}
    </ScrollView>
  );
}

function RecipientsSheet({ messId, item, onClose }: { messId: string; item: ShortageView; onClose: () => void }) {
  const r = useShortageRecipients(messId, item.id, true);
  return (
    <Sheet title={`${item.mealName}: tell in person`} onClose={onClose}>
      {r.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {r.error ? <Body tone="error">{describeError(r.error).message}</Body> : null}
      {r.data && r.data.students.length === 0 ? <Body>Everyone expected has been messaged or has collected.</Body> : null}
      {r.data?.waiting ? <Body tone="muted">{`${r.data.waiting} messages are still waiting to be sent.`}</Body> : null}
      {r.data?.students.map((s) => (
        <Text key={s.memberId} style={{ color: colors.charcoal }}>{`${s.studentName} — ${REASON[s.reason]}`}</Text>
      ))}
      <Button label="Close" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
