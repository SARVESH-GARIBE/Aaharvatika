import { RefreshControl, ScrollView } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { PublishedMenusResponse } from "@aaharvatika/shared";
import { api } from "../api/client";
import { describeError } from "../lib/errors";
import { useActiveMess } from "../mess/ActiveMess";
import { can } from "../auth/gate";
import { PERMISSIONS } from "@aaharvatika/shared";
import { useRouter } from "expo-router";
import { Button, ErrorState, MessChips, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useMessToday } from "../today/today.queries";
import { PublishedMenus } from "./PublishedMenus";

/** The server returns published menus for a date range (at most 31 days): today and the next six. */
export const MENU_DAYS = 7;
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What students currently see: the published menus. (Editing and publishing a menu is done on the website.) */
export default function MenuScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  // The range starts at the mess's own date (its time zone), not the phone's.
  const today = useMessToday(active.messId);
  const from = today.data?.businessDate ?? null;
  const menus = useQuery({
    queryKey: ["mess", active.messId, "published-menus", from],
    enabled: from !== null,
    queryFn: ({ signal }) => api<PublishedMenusResponse>(`/messes/${encodeURIComponent(active.messId)}/published-menus`, { query: { from: from!, to: addDays(from!, MENU_DAYS - 1) }, signal }),
  });
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={menus.isRefetching} onRefresh={() => void menus.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {menus.isPending && !today.isError ? <Splash /> : null}
      {today.isError ? <ErrorState title="Could not load the menu" message={describeError(today.error).message} requestId={describeError(today.error).requestId} onRetry={() => void today.refetch()} /> : null}
      {menus.isError && !menus.data ? <ErrorState title="Could not load the menu" message={describeError(menus.error).message} requestId={describeError(menus.error).requestId} onRetry={() => void menus.refetch()} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Edit and publish menus" onPress={() => router.push("/menu/edit")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Weekly templates" variant="secondary" onPress={() => router.push("/menu/templates")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Meals and service times" variant="secondary" onPress={() => router.push("/menu/meal-types")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Student menu link" variant="secondary" onPress={() => router.push("/menu/share")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Publication history" variant="secondary" onPress={() => router.push("/menu/publications")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Withdraw menus" variant="secondary" onPress={() => router.push("/menu/withdraw")} /> : null}
      {menus.data ? <PublishedMenus data={menus.data} /> : null}
    </ScrollView>
  );
}
