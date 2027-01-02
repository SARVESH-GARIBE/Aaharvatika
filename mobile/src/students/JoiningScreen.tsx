import { useMemo, useState } from "react";
import { ActivityIndicator, RefreshControl, Share, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { create as createQr } from "qrcode/lib/core/qrcode";
import { PERMISSIONS, type JoinApprovedResponse, type JoinRequestItem } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { QrMatrix } from "../billing/QrMatrix";
import { FormSheet } from "../billing/form";
import { apiBase } from "../config";
import { resolveWebBase } from "../deliveries/invite-link";
import { describeError } from "../lib/errors";
import { formatPhone } from "../lib/format";
import { useMessMutation } from "../lib/useMessMutation";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, EmptyState, MessChips } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import * as api from "./manage.api";

const WELCOME: Record<JoinApprovedResponse["welcome"], string> = {
  QUEUED: "The welcome message is on its way.",
  TEMPLATE_REQUIRED: "No welcome message was sent: they last wrote more than 24 hours ago. Ask them to send HELP to your number.",
  OPTED_OUT: "No welcome message was sent: they replied STOP.",
};

/** The text as rows of "0"/"1", which QrMatrix draws. */
export function qrRows(text: string): string[] {
  const { modules } = createQr(text, { errorCorrectionLevel: "M" });
  return Array.from({ length: modules.size }, (_, y) => Array.from({ length: modules.size }, (_, x) => (modules.data[y * modules.size + x] ? "1" : "0")).join(""));
}

/** The mess's joining QR code, and the students waiting for a decision. */
export default function JoiningScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.STUDENTS_MANAGE) && active.messStatus === "ACTIVE";
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {allowed ? (
        <View key={active.messId} style={{ gap: 12 }}>
          <Requests messId={active.messId} />
          <JoinQr messId={active.messId} messName={active.messName} />
        </View>
      ) : (
        <Body tone="muted">Students can join only an active mess that you manage.</Body>
      )}
    </Page>
  );
}

function Requests({ messId }: { messId: string }) {
  const router = useRouter();
  // Students send their WhatsApp message while this screen is open.
  const q = useQuery({ queryKey: ["mess", messId, "join-requests"], queryFn: ({ signal }) => api.listJoinRequests(messId, signal), refetchInterval: 30_000 });
  const approve = useMessMutation(messId, (id: string) => api.approveJoinRequest(messId, id));
  const reject = useMessMutation(messId, (id: string) => api.rejectJoinRequest(messId, id));
  const [rejecting, setRejecting] = useState<JoinRequestItem | null>(null);
  const added = approve.data;
  return (
    <Card title="Waiting for your approval">
      {added ? (
        <>
          <Body>{`Student added. ${WELCOME[added.welcome]}`}</Body>
          <Button label="Open the student" variant="secondary" onPress={() => router.push({ pathname: "/students/[studentId]", params: { studentId: added.studentId, messId } })} />
        </>
      ) : null}
      {approve.error ? <Body tone="error">{describeError(approve.error).message}</Body> : null}
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data && q.data.items.length === 0 ? <EmptyState text="No requests are waiting." /> : null}
      {q.data?.items.map((r) => (
        <View key={r.id} style={{ gap: 6 }}>
          <Text style={{ fontWeight: "700", color: colors.charcoal }}>{r.name}</Text>
          <Text style={{ color: colors.muted }}>{`${formatPhone(r.phone)} · number confirmed on WhatsApp`}</Text>
          <ChipRow>
            <Button label={`Approve ${r.name}`} busy={approve.isPending && approve.variables === r.id} disabled={approve.isPending} onPress={() => approve.mutate(r.id)} />
            <Button label={`Reject ${r.name}`} variant="secondary" onPress={() => (reject.reset(), setRejecting(r))} />
          </ChipRow>
        </View>
      ))}
      {q.data && q.data.unverified > 0 ? <Body tone="muted">{`${q.data.unverified} not yet confirmed on WhatsApp.`}</Body> : null}
      {q.data ? <Button label="Refresh requests" variant="secondary" busy={q.isRefetching} onPress={() => void q.refetch()} /> : null}
      {rejecting ? (
        <FormSheet title={`Reject ${rejecting.name}?`} onClose={() => setRejecting(null)} pending={reject.isPending} error={reject.error} submit="Reject request" danger onSubmit={() => reject.mutate(rejecting.id, { onSuccess: () => setRejecting(null) })}>
          <Body>They are not added to your mess and no message is sent.</Body>
        </FormSheet>
      ) : null}
    </Card>
  );
}

function JoinQr({ messId, messName }: { messId: string; messName: string }) {
  const q = useQuery({ queryKey: ["mess", messId, "join-link"], queryFn: ({ signal }) => api.getJoinLink(messId, signal) });
  const rotate = useMessMutation(messId, () => api.rotateJoinLink(messId));
  const disable = useMessMutation(messId, () => api.disableJoinLink(messId));
  const [dialog, setDialog] = useState<"rotate" | "disable" | null>(null);
  const token = q.data?.token;
  const url = token ? `${resolveWebBase(process.env.EXPO_PUBLIC_WEB_BASE_URL, apiBase())}/join/${token}` : null;
  const rows = useMemo(() => (url ? qrRows(url) : null), [url]);
  return (
    <Card title="Joining QR code">
      <Body tone="muted">Students scan it, enter their number and confirm it by messaging your own WhatsApp number. You approve each student.</Body>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data && q.data.whatsappNumber === null ? <Body tone="error">Connect your WhatsApp number first (on the website). Students cannot join until then.</Body> : null}
      {q.data && !url ? <Button label="Create the QR code" busy={rotate.isPending} onPress={() => rotate.mutate(undefined)} /> : null}
      {rotate.error && !dialog ? <Body tone="error">{describeError(rotate.error).message}</Body> : null}
      {url && rows ? (
        <>
          <View style={{ alignItems: "center" }}>
            <QrMatrix rows={rows} label={`QR code to join ${messName}`} size={260} />
          </View>
          <Text selectable style={{ color: colors.charcoal }}>{url}</Text>
          <Button label="Share link" onPress={() => void Share.share({ message: `Join ${messName}: ${url}` })} />
          <ChipRow>
            <Button label="Replace QR code" variant="secondary" onPress={() => (rotate.reset(), setDialog("rotate"))} />
            <Button label="Turn off joining" variant="danger" onPress={() => (disable.reset(), setDialog("disable"))} />
          </ChipRow>
        </>
      ) : null}
      {dialog === "rotate" ? (
        <FormSheet title="Replace the joining QR code?" onClose={() => setDialog(null)} pending={rotate.isPending} error={rotate.error} submit="Replace" onSubmit={() => rotate.mutate(undefined, { onSuccess: () => setDialog(null) })}>
          <Body>The current QR code and link stop working at once, including printed copies.</Body>
        </FormSheet>
      ) : null}
      {dialog === "disable" ? (
        <FormSheet title="Turn off student joining?" onClose={() => setDialog(null)} pending={disable.isPending} error={disable.error} submit="Turn off" danger onSubmit={() => disable.mutate(undefined, { onSuccess: () => setDialog(null) })}>
          <Body>The QR code and link stop working at once. Requests already waiting stay here.</Body>
        </FormSheet>
      ) : null}
    </Card>
  );
}
