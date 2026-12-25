import { RefreshControl, ScrollView } from "react-native";
import { describeError } from "../lib/errors";
import { PublishedMenus } from "../menu/PublishedMenus";
import { ErrorState, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useKitchenMenus } from "./kitchen.queries";

export default function KitchenMenuScreen() {
  const menus = useKitchenMenus();
  if (menus.isPending) return <Splash />;
  if (menus.isError && !menus.data) return <ErrorState title="Could not load the menu" message={describeError(menus.error).message} requestId={describeError(menus.error).requestId} onRetry={() => void menus.refetch()} />;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={menus.isRefetching} onRefresh={() => void menus.refetch()} colors={[colors.brand600]} />}>
      <PublishedMenus data={menus.data!} />
    </ScrollView>
  );
}
