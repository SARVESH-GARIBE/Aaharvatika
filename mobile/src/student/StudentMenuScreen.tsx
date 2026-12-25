import { RefreshControl, ScrollView } from "react-native";
import { describeError } from "../lib/errors";
import { PublishedMenus } from "../menu/PublishedMenus";
import { ErrorState, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useStudentMess } from "./StudentMess";
import { useMenu } from "./student.queries";

/** What the mess has published for the coming days: the same menu the owner and the kitchen see. */
export default function StudentMenuScreen() {
  const { mess } = useStudentMess();
  const menu = useMenu(mess.messId);
  if (menu.isPending) return <Splash />;
  if (menu.isError && !menu.data) return <ErrorState title="Could not load the menu" message={describeError(menu.error).message} requestId={describeError(menu.error).requestId} onRetry={() => void menu.refetch()} />;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={menu.isRefetching} onRefresh={() => void menu.refetch()} colors={[colors.brand600]} />}>
      <PublishedMenus data={menu.data!} />
    </ScrollView>
  );
}
