import { RefreshControl, ScrollView, Text } from "react-native";
import { useRouter } from "expo-router";
import { useLogout, useMe } from "../auth/auth.hooks";
import { describeError } from "../lib/errors";
import { formatBusinessDate, formatTimeIn } from "../lib/time";
import { STATUS_LABEL } from "../attendance/AttendanceScreen";
import { Body, Button, Card, ErrorState, Pill, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useAttendanceAction, useOwnAttendance } from "./kitchen.queries";

export default function KitchenMeScreen() {
  const me = useMe();
  const att = useOwnAttendance();
  const action = useAttendanceAction();
  const logout = useLogout();
  const router = useRouter();
  if (att.isPending) return <Splash />;
  if (att.isError && !att.data) return <ErrorState title="Could not load your attendance" message={describeError(att.error).message} requestId={describeError(att.error).requestId} onRetry={() => void att.refetch()} />;
  const a = att.data!;
  const checkedIn = a.today === "PRESENT" && Boolean(a.checkInAt);
  const out = Boolean(a.checkOutAt);
  const m = me.data?.memberships.find((x) => x.role === "KITCHEN_STAFF");
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={att.isRefetching} onRefresh={() => void att.refetch()} colors={[colors.brand600]} />}>
      <Card title={me.data?.user.name ?? "Kitchen staff"}>
        <Text style={{ color: colors.muted }}>{m ? `${m.messName} · Kitchen staff` : "Kitchen staff"}</Text>
      </Card>
      <Card title={`Attendance · ${formatBusinessDate(a.date)}`}>
        <Pill text={a.today ? STATUS_LABEL[a.today] : "Not marked yet"} tone={a.today === "PRESENT" ? "success" : a.today ? "warning" : "neutral"} />
        {a.checkInAt ? <Text style={{ color: colors.charcoal }}>{`In at ${formatTimeIn(a.checkInAt, "Asia/Kolkata")}${a.checkOutAt ? ` · out at ${formatTimeIn(a.checkOutAt, "Asia/Kolkata")}` : ""}`}</Text> : null}
        {action.isError ? <Body tone="error">{describeError(action.error).message}</Body> : null}
        {!a.today ? <Button label="Check in" onPress={() => action.mutate("in")} busy={action.isPending} /> : null}
        {checkedIn && !out ? <Button label="Check out" variant="secondary" onPress={() => action.mutate("out")} busy={action.isPending} /> : null}
        <Text style={{ color: colors.muted }}>{`This month: ${a.month.present} present · ${a.month.absent} absent · ${a.month.onLeave} on leave`}</Text>
      </Card>
      <Button label="Ask the assistant" variant="secondary" onPress={() => router.push("/kitchen-assistant")} />
      <Button label="Sign out" variant="secondary" onPress={() => logout.mutate()} busy={logout.isPending} />
    </ScrollView>
  );
}
