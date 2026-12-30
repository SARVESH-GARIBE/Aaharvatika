import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { QrMatrix } from "../billing/QrMatrix";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, EmptyState, ErrorState, MessChips, Sheet } from "../ui/components";
import { colors, space } from "../ui/theme";
import { printPoster, sharePosterPdf } from "./kitchenqr";
import { getOwnerQr, makeOwnerQr, revokeOwnerQr, setOwnerQrSettings, shareOwnerQr } from "./owner.api";

type Ask = null | "replace" | "revoke";

/**
 * The mess's one permanent Kitchen QR. Scanning it takes the meal: a student enters their number, gets a one-time code by SMS, and the meal is recorded. It names the mess only. Making a new one
 * stops the old one working, and revoking turns it off, so both ask first. Sending tells the assigned kitchen staff.
 */
export default function OwnerKitchenQrScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const qc = useQueryClient();
  const key = ["kitchen-qr", active.messId];
  const q = useQuery({ queryKey: key, queryFn: ({ signal }) => getOwnerQr(active.messId, signal) });
  const done = () => qc.invalidateQueries({ queryKey: key });
  const make = useMutation({ mutationFn: () => makeOwnerQr(active.messId), onSuccess: done });
  const revoke = useMutation({ mutationFn: () => revokeOwnerQr(active.messId), onSuccess: done });
  const share = useMutation({ mutationFn: () => shareOwnerQr(active.messId) });
  const settings = useMutation({ mutationFn: (autoApprove: boolean) => setOwnerQrSettings(active.messId, { autoApprove }), onSuccess: done });
  const [ask, setAsk] = useState<Ask>(null);
  const [note, setNote] = useState<string | null>(null);
  const qr = q.data?.qr ?? null;
  const rows = qr?.matrix?.rows ?? null;
  const err = make.error ?? revoke.error ?? share.error ?? settings.error;
  const run = async (fn: () => Promise<unknown>) => {
    setNote(null);
    try {
      if ((await fn()) === false) setNote("Sharing is not available on this phone. Use Print and choose Save as PDF.");
    } catch (e) {
      setNote(describeError(e).message);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isPending} onRefresh={() => void q.refetch()} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {q.isPending ? <Body>Loading…</Body> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load the Kitchen QR" message={describeError(q.error).message} requestId={describeError(q.error).requestId ?? null} onRetry={() => void q.refetch()} /> : null}
      {q.data && !qr ? (
        <>
          <EmptyState title="No Kitchen QR yet" text="Make one QR for the dining counter. Students scan it to see their own meals." />
          <Button label="Make the Kitchen QR" onPress={() => make.mutate()} busy={make.isPending} />
        </>
      ) : null}
      {qr ? (
        <Card title={active.messName}>
          {rows ? (
            <View style={{ alignItems: "center" }}>
              <QrMatrix rows={rows} label={`Kitchen QR code for ${active.messName}`} />
            </View>
          ) : (
            <Body tone="error">The QR cannot be drawn here because the server does not know the site address yet.</Body>
          )}
          {rows ? <Button label="Print" onPress={() => void run(() => printPoster(active.messName, rows))} /> : null}
          {rows ? <Button label="Save or share as PDF" variant="secondary" onPress={() => void run(() => sharePosterPdf(active.messName, rows))} /> : null}
          <Button label="Send to kitchen staff" onPress={() => share.mutate()} busy={share.isPending} />
          {share.data ? <Body>{share.data.recipients === 0 ? "No kitchen staff are assigned to this mess yet." : `Sent to ${share.data.recipients} kitchen staff.`}</Body> : null}
          <Body>{qr.autoApprove ? "New students who prove their number are enrolled and served at once." : "New students ask to join and you approve them under Students."}</Body>
          <Button label={qr.autoApprove ? "Ask me to approve new students" : "Let new students join from the QR"} variant="secondary" onPress={() => settings.mutate(!qr.autoApprove)} busy={settings.isPending} />
          <Button label="Make a new QR" variant="secondary" onPress={() => setAsk("replace")} />
          <Button label="Turn the QR off" variant="secondary" onPress={() => setAsk("revoke")} />
        </Card>
      ) : null}
      {err ? <Body tone="error">{describeError(err).message}</Body> : null}
      {note ? <Body tone="error">{note}</Body> : null}
      {ask ? (
        <Sheet title={ask === "replace" ? "Make a new QR?" : "Turn the QR off?"} onClose={() => setAsk(null)}>
          <Body>{ask === "replace" ? "The printed QR will stop working. Kitchen staff are told to print the new one." : "Students will not be able to open their meals by scanning until you make a new QR."}</Body>
          <Button label={ask === "replace" ? "Make a new QR" : "Turn off"} onPress={() => { (ask === "replace" ? make : revoke).mutate(); setAsk(null); }} />
          <Button label="Cancel" variant="secondary" onPress={() => setAsk(null)} />
        </Sheet>
      ) : null}
    </ScrollView>
  );
}
