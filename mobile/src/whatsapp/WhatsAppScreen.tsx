import { Alert, RefreshControl, ScrollView, Text } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDay } from "../lib/format";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, ErrorState, MessChips, Pill, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { AutoMessagesCard } from "./AutoMessagesCard";
import { createLinkCode, getConnection, getOwnerLink, unlinkOwner } from "./whatsapp.api";

const LINK_KEY = ["whatsapp", "owner-link"] as const;

export default function WhatsAppScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const qc = useQueryClient();
  const connection = useQuery({ queryKey: ["mess", active.messId, "whatsapp", "connection"], queryFn: ({ signal }) => getConnection(active.messId, signal) });
  const link = useQuery({ queryKey: LINK_KEY, queryFn: ({ signal }) => getOwnerLink(signal) });
  const code = useMutation({ mutationFn: createLinkCode, onSuccess: () => qc.invalidateQueries({ queryKey: LINK_KEY }) });
  const unlink = useMutation({ mutationFn: unlinkOwner, onSuccess: () => { code.reset(); return qc.invalidateQueries({ queryKey: LINK_KEY }); } });
  const refreshing = connection.isRefetching || link.isRefetching;

  if (connection.isPending || link.isPending) return <Splash />;
  if (connection.isError && !connection.data) return <ErrorState title="Could not load WhatsApp" message={describeError(connection.error).message} requestId={describeError(connection.error).requestId} onRetry={() => void connection.refetch()} />;
  const c = connection.data?.connection ?? null;
  const l = link.data;

  function askUnlink() {
    Alert.alert("Unlink your number?", "The WhatsApp assistant will stop answering this number. You can link it again with a new code.", [
      { text: "Keep it", style: "cancel" },
      { text: "Unlink", style: "destructive", onPress: () => unlink.mutate() },
    ]);
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void Promise.all([connection.refetch(), link.refetch()])} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <Card title="Mess WhatsApp number">
        {c ? (
          <>
            <Pill text={c.status === "CONNECTED" ? "Connected" : "Needs reconnecting"} tone={c.status === "CONNECTED" ? "success" : "danger"} />
            <Text style={{ fontSize: 18, fontWeight: "700", color: colors.charcoal }}>{c.displayPhoneNumber}</Text>
            {c.problem ? <Body tone="error">{c.problem}</Body> : null}
            {c.status !== "CONNECTED" ? <Body>Reconnect this number from the website (Meta's sign-in runs in a browser).</Body> : null}
          </>
        ) : (
          <Body>No WhatsApp number is connected for this mess. Connect one from the website (Meta's sign-in runs in a browser).</Body>
        )}
      </Card>
      <AutoMessagesCard messId={active.messId} />
      <Card title="Your WhatsApp assistant">
        {l && !l.deliveryEnabled ? <Body>The assistant cannot answer until a mess number is connected.</Body> : null}
        {l?.linked ? (
          <>
            <Pill text="Linked" tone="success" />
            <Text style={{ color: colors.charcoal }}>{`Your number ${l.phoneMasked ?? ""}${l.linkedAt ? ` · linked ${formatDay(l.linkedAt)}` : ""}${l.lastUsedAt ? ` · last used ${formatDay(l.lastUsedAt)}` : ""}`}</Text>
            <Button label="Unlink my number" variant="secondary" onPress={askUnlink} busy={unlink.isPending} />
          </>
        ) : (
          <>
            <Body>Link your own phone to ask the assistant about today's counts, dues and more.</Body>
            {code.data ? (
              <Card label="Link code">
                <Text style={{ fontSize: 28, fontWeight: "800", letterSpacing: 2, color: colors.charcoal }} selectable>{code.data.code}</Text>
                <Body>{`Send "${code.data.instruction}" from your phone to the mess's WhatsApp number. The code works once and expires in 15 minutes.`}</Body>
              </Card>
            ) : null}
            <Button label={code.data ? "Get a new code" : "Get a link code"} onPress={() => code.mutate()} busy={code.isPending} />
          </>
        )}
        {code.isError ? <Body tone="error">{describeError(code.error).message}</Body> : null}
        {unlink.isError ? <Body tone="error">{describeError(unlink.error).message}</Body> : null}
      </Card>
    </ScrollView>
  );
}
