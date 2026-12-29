import { useRouter } from "expo-router";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { describeError } from "../lib/errors";
import { Body, Button, Card, EmptyState, ErrorState, Pill } from "../ui/components";
import { colors, space } from "../ui/theme";
import { screenFor } from "./links";
import type { NotificationScope } from "./notifications.api";
import { useMarkRead, useNotifications } from "./notifications.queries";

const TONE = { INFO: "neutral", SUCCESS: "success", WARNING: "warning", CRITICAL: "danger" } as const;

/** Notifications inside the app. Tapping one marks it read and opens the screen it is about. */
export function NotificationsScreen({ scope }: { scope: NotificationScope }) {
  const router = useRouter();
  const list = useNotifications(scope);
  const mark = useMarkRead(scope);
  const items = list.data?.items ?? [];
  const open = (id: string, link: string | null, read: boolean) => {
    if (!read) mark.mutate({ ids: [id] });
    const to = screenFor(link, scope);
    if (to) router.push(to as never);
  };
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isPending} onRefresh={() => void list.refetch()} />}>
      {list.isPending ? <Body>Loading…</Body> : null}
      {list.isError && !list.data ? <ErrorState title="Could not load notifications" message={describeError(list.error).message} requestId={describeError(list.error).requestId ?? null} onRetry={() => void list.refetch()} /> : null}
      {list.data && items.length === 0 ? <EmptyState title="Nothing new" text="Updates for you will appear here." /> : null}
      {list.data && list.data.unread > 0 ? <Button label={`Mark all read (${list.data.unread})`} variant="secondary" onPress={() => mark.mutate({ all: true })} busy={mark.isPending} /> : null}
      {items.map((n) => (
        <Card key={n.id}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ flex: 1, fontWeight: n.read ? "600" : "800", color: colors.charcoal }}>{n.title}</Text>
            {!n.read ? <Pill text="New" tone={TONE[n.severity]} /> : null}
          </View>
          {n.body ? <Body>{n.body}</Body> : null}
          {screenFor(n.link, scope) ? <Button label="Open" variant="secondary" onPress={() => open(n.id, n.link, n.read)} /> : n.read ? null : <Button label="Mark read" variant="secondary" onPress={() => mark.mutate({ ids: [n.id] })} />}
        </Card>
      ))}
    </ScrollView>
  );
}
