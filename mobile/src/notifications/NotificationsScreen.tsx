import type { NotificationView } from "@aaharvatika/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl } from "react-native";
import { describeError } from "../lib/errors";
import { messageTime } from "../inbox/view";
import { Body, Button, Chip, EmptyState, ErrorState, ListRow, Pill, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import { appHref } from "./links";
import { getNotifications, markNotificationsRead } from "./notifications.api";

const SEVERITY = { CRITICAL: ["Needs attention", "danger"], WARNING: ["Warning", "warning"], SUCCESS: ["Done", "success"], INFO: ["Update", "neutral"] } as const;

export const notificationsKey = (scope: string) => ["mess", scope, "notifications"] as const;

/** Newest first, 20 at a time; refreshes while open (there is no push notification yet). */
export function useNotificationList(scope: string, live: boolean) {
  return useInfiniteQuery({
    queryKey: notificationsKey(scope),
    queryFn: ({ pageParam, signal }) => getNotifications(scope, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: live ? 30_000 : false,
  });
}

export function NotificationList({ scope, header }: { scope: string; header?: React.ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();
  const list = useNotificationList(scope, useIsFocused());
  const [unreadOnly, setUnreadOnly] = useState(false);
  const mark = useMutation({ mutationFn: (ids: string[] | "all") => markNotificationsRead(scope, ids), onSuccess: () => qc.invalidateQueries({ queryKey: notificationsKey(scope) }) });

  if (list.isPending) return <Splash />;
  if (!list.data) {
    const e = describeError(list.error);
    return <ErrorState title="Could not load notifications" message={e.message} requestId={e.requestId} onRetry={() => void list.refetch()} />;
  }
  const unread = list.data.pages[0]?.unread ?? 0;
  const all = list.data.pages.flatMap((p) => p.items);
  const items = unreadOnly ? all.filter((n) => !n.read) : all;

  function open(n: NotificationView) {
    if (!n.read) mark.mutate([n.id]);
    const href = appHref(n.link);
    if (href) router.push(href);
  }

  return (
    <Page refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}>
      {header}
      <ChipRow>
        <Chip label="All" on={!unreadOnly} onPress={() => setUnreadOnly(false)} />
        <Chip label={`Unread (${unread})`} on={unreadOnly} onPress={() => setUnreadOnly(true)} />
      </ChipRow>
      <Button label="Mark all as read" variant="secondary" onPress={() => mark.mutate("all")} busy={mark.isPending} disabled={unread === 0} />
      {mark.isError ? <Body tone="error">{describeError(mark.error).message}</Body> : null}
      {items.length === 0 ? <EmptyState text={unreadOnly ? "Nothing unread" : "No notifications yet"} /> : null}
      {items.map((n) => (
        <ListRow
          key={n.id}
          title={n.title}
          subtitle={`${n.body ? `${n.body}\n` : ""}${messageTime(n.createdAt)}`}
          selected={!n.read}
          trailing={<Pill text={SEVERITY[n.severity][0]} tone={SEVERITY[n.severity][1]} />}
          chevron={appHref(n.link) !== null}
          onPress={() => open(n)}
        />
      ))}
      {list.hasNextPage ? <Button label="Load older" variant="secondary" onPress={() => void list.fetchNextPage()} busy={list.isFetchingNextPage} /> : null}
    </Page>
  );
}
