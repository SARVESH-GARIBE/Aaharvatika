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
import { PublishedMenus } from "./PublishedMenus";

/** What students currently see: the published menus. (Editing and publishing a menu is done on the website.) */
export default function MenuScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const menus = useQuery({ queryKey: ["mess", active.messId, "published-menus"], queryFn: ({ signal }) => api<PublishedMenusResponse>(`/messes/${encodeURIComponent(active.messId)}/published-menus`, { signal }) });
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={menus.isRefetching} onRefresh={() => void menus.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {menus.isPending ? <Splash /> : null}
      {menus.isError && !menus.data ? <ErrorState title="Could not load the menu" message={describeError(menus.error).message} requestId={describeError(menus.error).requestId} onRetry={() => void menus.refetch()} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Edit and publish menus" onPress={() => router.push("/menu/edit")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Weekly templates" variant="secondary" onPress={() => router.push("/menu/templates")} /> : null}
      {can(active.role, PERMISSIONS.MENUS_MANAGE) ? <Button label="Meals and service times" variant="secondary" onPress={() => router.push("/menu/meal-types")} /> : null}
      {menus.data ? <PublishedMenus data={menus.data} /> : null}
    </ScrollView>
  );
}
