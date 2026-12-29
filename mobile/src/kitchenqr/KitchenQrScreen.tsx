import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { QrMatrix } from "../billing/QrMatrix";
import { describeError } from "../lib/errors";
import { Body, Button, Card, EmptyState, ErrorState } from "../ui/components";
import { colors, space } from "../ui/theme";
import { getKitchenQr, printPoster, sharePosterPdf } from "./kitchenqr";

/** The kitchen QR for the dining counter: view it, print it, save it as a PDF, and come back to it any time. Read-only. */
export function KitchenQrScreen() {
  const q = useQuery({ queryKey: ["kitchen", "kitchen-qr"], queryFn: ({ signal }) => getKitchenQr(signal) });
  const [note, setNote] = useState<string | null>(null);
  const qr = q.data?.qr ?? null;
  const act = async (fn: () => Promise<unknown>) => {
    setNote(null);
    try {
      const done = await fn();
      if (done === false) setNote("Sharing is not available on this phone. Use Print and choose Save as PDF.");
    } catch (e) {
      setNote(describeError(e).message);
    }
  };
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isPending} onRefresh={() => void q.refetch()} />}>
      {q.isPending ? <Body>Loading…</Body> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load the Kitchen QR" message={describeError(q.error).message} requestId={describeError(q.error).requestId ?? null} onRetry={() => void q.refetch()} /> : null}
      {q.data && !qr ? <EmptyState title="No Kitchen QR yet" text="Your Messwala has not made one, or has turned it off. You will be notified when it is ready." /> : null}
      {q.data && qr && !qr.matrix ? <EmptyState title="The QR cannot be drawn here" text="The server does not know the site address yet. Ask your Messwala to print it from the website." /> : null}
      {q.data && qr?.matrix ? (
        <Card title={q.data.messName}>
          <View style={{ alignItems: "center", gap: 12 }}>
            <QrMatrix rows={qr.matrix.rows} label={`Kitchen QR code for ${q.data.messName}`} />
            <Body>Print this and put it where students eat. Students scan it with their phone camera to see their own meals.</Body>
          </View>
          <Button label="Print" onPress={() => void act(() => printPoster(q.data.messName, qr.matrix!.rows))} />
          <Button label="Save or share as PDF" variant="secondary" onPress={() => void act(() => sharePosterPdf(q.data.messName, qr.matrix!.rows))} />
          {note ? <Body tone="error">{note}</Body> : null}
        </Card>
      ) : null}
    </ScrollView>
  );
}
