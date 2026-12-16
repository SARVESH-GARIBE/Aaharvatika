import { isDemo } from "../demo/demo-mode";
import type { NotificationListResponse, NotificationView } from "@aaharvatika/shared";
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { todayKeys } from "../today/today.queries";
import { getNotifications, KITCHEN_SCOPE, markNotificationsRead, notificationStreamUrl } from "./notifications.api";

const PAGE = 20;
type Pages = InfiniteData<NotificationListResponse, string | undefined>;

/** Under the mess key, so anything that refreshes the mess also refreshes its notifications. */
export const notificationsKey = (messId: string) => ["mess", messId, "notifications"] as const;

/**
 * Newest first, 20 at a time. No polling: new ones arrive through the live stream; when that is unavailable the
 * list refreshes when the window regains focus.
 */
export const useNotifications = (messId: string | undefined) =>
  useInfiniteQuery({
    queryKey: notificationsKey(messId ?? ""),
    queryFn: ({ pageParam, signal }) => getNotifications(messId ?? "", pageParam, PAGE, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(messId),
    refetchOnWindowFocus: true,
  });

export const unreadOf = (data: InfiniteData<NotificationListResponse, unknown> | undefined) => data?.pages[0]?.unread ?? 0;
export const itemsOf = (data: InfiniteData<NotificationListResponse, unknown> | undefined): NotificationView[] => data?.pages.flatMap((p) => p.items) ?? [];

/** Marks read and updates the cached list in place (no refetch of every page). */
export function useMarkNotificationsRead(messId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[] | "all") => markNotificationsRead(messId, ids === "all" ? { all: true } : { ids }),
    onSuccess: ({ unread }, ids) => {
      const read = (n: NotificationView) => (ids === "all" || ids.includes(n.id) ? { ...n, read: true } : n);
      client.setQueryData<Pages>(notificationsKey(messId), (data) =>
        data ? { ...data, pages: data.pages.map((p, i) => ({ ...p, items: p.items.map(read), unread: i === 0 ? unread : p.unread })) } : data,
      );
    },
  });
}

/**
 * Listens for new notifications while mounted (one EventSource per mess), and for `cooking` events (a meal's cooking
 * status changed), which refresh that scope's Today read. On each one the first page is refetched;
 * important unread ones are passed to `onImportant` once each. A 204 from the server (live delivery not configured)
 * closes the source for good; a dropped connection reconnects by itself and refreshes on return, and a `resync` from
 * the server (its database listener reconnected) refreshes too.
 */
export function useNotificationStream(messId: string | undefined, onImportant: (n: NotificationView) => void) {
  const client = useQueryClient();
  const callback = useRef(onImportant);
  callback.current = onImportant;

  useEffect(() => {
    if (!messId || typeof EventSource === "undefined" || isDemo()) return;
    const key = notificationsKey(messId);
    const announced = new Set<string>();
    let dropped = false;
    const source = new EventSource(notificationStreamUrl(messId));
    const refresh = async (newId?: string) => {
      const first = await getNotifications(messId, undefined, PAGE).catch(() => null);
      if (!first) return;
      // Replace page one only; older pages stay as loaded.
      client.setQueryData<Pages>(key, (data) => (data ? { ...data, pages: [first, ...data.pages.slice(1)] } : { pages: [first], pageParams: [undefined] }));
      const item = newId ? first.items.find((n) => n.id === newId) : undefined;
      if (item && item.important && !item.read && !announced.has(item.id)) {
        announced.add(item.id);
        callback.current(item);
      }
    };
    // A meal's cooking status changed (S1): the Today screen re-reads, so it updates without a reload or polling.
    const todayKey = messId === KITCHEN_SCOPE ? todayKeys.kitchen : todayKeys.mess(messId);
    const refreshToday = () => void client.invalidateQueries({ queryKey: todayKey });
    source.addEventListener("cooking", refreshToday);
    source.addEventListener("notification", (event) => {
      let id: unknown;
      try {
        id = (JSON.parse((event as MessageEvent<string>).data) as { id?: unknown }).id;
      } catch {
        return;
      }
      if (typeof id === "string") void refresh(id);
    });
    // The server's own listener reconnected: anything announced meanwhile was lost, so re-read.
    source.addEventListener("resync", () => {
      void refresh();
      refreshToday();
    });
    source.addEventListener("open", () => {
      if (dropped) {
        void refresh();
        refreshToday();
      }
      dropped = false;
    });
    source.addEventListener("error", () => {
      dropped = true;
    });
    return () => source.close();
  }, [messId, client]);
}
