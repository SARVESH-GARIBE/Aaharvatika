import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useLogout } from "../auth/auth.hooks";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { Body, Button, Card, Pill, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useStudentMess } from "./StudentMess";
import { useBill, usePlan } from "./student.queries";

/** Where the student stands: the mess, the meal plan, what is due. Everything is read from the server for THIS student. */
export default function StudentHomeScreen() {
  const { mess, count, change } = useStudentMess();
  const plan = usePlan(mess.messId);
  const bill = useBill(mess.messId);
  const logout = useLogout();
  const router = useRouter();
  if (plan.isPending && bill.isPending) return <Splash />;
  const subs = plan.data?.subscriptions ?? [];
  const refetch = () => void Promise.all([plan.refetch(), bill.refetch()]);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={plan.isRefetching || bill.isRefetching} onRefresh={refetch} colors={[colors.brand600]} />}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: colors.muted }}>{`Namaste${mess.displayName ? `, ${mess.displayName}` : ""}!`}</Text>
        <Text style={{ fontSize: 22, fontWeight: "800", color: colors.charcoal }}>{mess.messName}</Text>
      </View>
      <Card title="Your meal plan">
        {plan.isError ? <Body tone="error">{describeError(plan.error).message}</Body> : null}
        {plan.data && subs.length === 0 ? <Body tone="muted">You have no meal plan right now. Ask your mess.</Body> : null}
        {subs.map((s) => (
          <View key={s.id} style={{ gap: 2 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text style={{ fontWeight: "700", color: colors.charcoal, flexShrink: 1 }}>{s.plan.planName}</Text>
              <Pill text={s.status === "ACTIVE" ? "Active" : s.status === "UPCOMING" ? "Starts soon" : s.status === "CANCELLED" ? "Cancelled" : "Ended"} tone={s.status === "ACTIVE" ? "success" : "neutral"} />
            </View>
            <Text style={{ color: colors.muted }}>{`${formatPaise(s.plan.pricePaise)} · from ${formatDay(s.startsOn)}${s.endsOn ? ` to ${formatDay(s.endsOn)}` : ""}`}</Text>
          </View>
        ))}
      </Card>
      <Card title="Your bill">
        {bill.isError ? <Body tone="error">{describeError(bill.error).message}</Body> : null}
        {bill.data ? (
          <>
            <Text style={{ fontSize: 28, fontWeight: "700", color: bill.data.duePaise > 0 ? colors.danger : colors.charcoal }}>{formatPaise(bill.data.duePaise)}</Text>
            <Text style={{ color: colors.muted }}>{bill.data.duePaise > 0 ? "due" : "nothing due"}</Text>
            <Button label="See bill and pay" variant="secondary" onPress={() => router.push("/student-bill")} />
          </>
        ) : null}
      </Card>
      <Button label="My attendance" variant="secondary" onPress={() => router.push("/student-attendance")} />
      <Button label="My delivery address" variant="secondary" onPress={() => router.push("/student-address")} />
      {count > 1 ? <Button label="Switch mess" variant="secondary" onPress={change} /> : null}
      <Button label="Sign out" variant="secondary" onPress={() => logout.mutate()} busy={logout.isPending} />
    </ScrollView>
  );
}
