import { useQuery } from "@tanstack/react-query";
import { getMessToday } from "./today.api";

/** Counts move while meals are served, so Today refreshes on its own (only while the app is in the foreground). */
export const TODAY_REFRESH_MS = 60_000;

export const todayKey = (messId: string) => ["mess", messId, "today"] as const;

/**
 * `active` = Today is the screen the owner is looking at. While it is not (another tab is open) the query is switched
 * off: no polling, no refetch when the app returns to the foreground. Switching it back on refreshes data older than
 * the stale time in one request (react-query merges it with any request already in flight). The app being in the
 * background stops the polling too (see the focus manager in app/_layout.tsx).
 */
export const useMessToday = (messId: string, active = true) =>
  useQuery({ queryKey: todayKey(messId), queryFn: ({ signal }) => getMessToday(messId, signal), enabled: active, refetchInterval: active ? TODAY_REFRESH_MS : false });
