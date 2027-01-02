import { useState } from "react";
import { ActivityIndicator, Linking, Share, Text } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { PERMISSIONS } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { FormSheet } from "../billing/form";
import { apiBase } from "../config";
import { resolveWebBase } from "../deliveries/invite-link";
import { describeError } from "../lib/errors";
import { useMessMutation } from "../lib/useMessMutation";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, MessChips } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import * as api from "./publications.api";

export default function ShareScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.MENUS_MANAGE) && active.messStatus === "ACTIVE";
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {allowed ? <MenuLink key={active.messId} messId={active.messId} /> : <Body tone="muted">The student menu link needs an active mess that you manage.</Body>}
    </Page>
  );
}

/** One link that shows this mess's published menus to anyone who has it, with no sign-in. */
function MenuLink({ messId }: { messId: string }) {
  const q = useQuery({ queryKey: ["mess", messId, "menu-share"], queryFn: ({ signal }) => api.getMenuShare(messId, signal) });
  const rotate = useMessMutation(messId, () => api.rotateMenuShare(messId));
  const disable = useMessMutation(messId, () => api.disableMenuShare(messId));
  const [dialog, setDialog] = useState<"rotate" | "disable" | null>(null);
  const token = q.data?.token;
  const url = token ? `${resolveWebBase(process.env.EXPO_PUBLIC_WEB_BASE_URL, apiBase())}/menu/${token}` : null;
  return (
    <Card title={url ? "The link is on" : "Student menu link"}>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data && !url ? (
        <>
          <Body tone="muted">Turn it on to get a link to share, for example in your students' WhatsApp group.</Body>
          {rotate.error ? <Body tone="error">{describeError(rotate.error).message}</Body> : null}
          <Button label="Turn on the link" busy={rotate.isPending} onPress={() => rotate.mutate(undefined)} />
        </>
      ) : null}
      {url ? (
        <>
          <Text selectable style={{ color: colors.charcoal }}>{url}</Text>
          <Body tone="muted">Anyone with this link sees your published menus.</Body>
          <Button label="Share link" onPress={() => void Share.share({ message: url })} />
          <ChipRow>
            <Button label="Open" variant="secondary" onPress={() => void Linking.openURL(url)} />
            <Button label="Replace link" variant="secondary" onPress={() => (rotate.reset(), setDialog("rotate"))} />
            <Button label="Turn off" variant="danger" onPress={() => (disable.reset(), setDialog("disable"))} />
          </ChipRow>
        </>
      ) : null}
      {dialog === "rotate" ? (
        <FormSheet title="Replace the student menu link?" onClose={() => setDialog(null)} pending={rotate.isPending} error={rotate.error} submit="Replace link" onSubmit={() => rotate.mutate(undefined, { onSuccess: () => setDialog(null) })}>
          <Body>The current link stops working at once. Students will need the new one.</Body>
        </FormSheet>
      ) : null}
      {dialog === "disable" ? (
        <FormSheet title="Turn off the student menu link?" onClose={() => setDialog(null)} pending={disable.isPending} error={disable.error} submit="Turn off link" danger onSubmit={() => disable.mutate(undefined, { onSuccess: () => setDialog(null) })}>
          <Body>The link stops working at once. You can turn on a new one later.</Body>
        </FormSheet>
      ) : null}
    </Card>
  );
}
