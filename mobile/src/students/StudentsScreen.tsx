import { useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { PERMISSIONS, type StudentResponse } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { ChipRow } from "../ui/layout";
import { describeError } from "../lib/errors";
import { formatPhone } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Avatar, Button, Chip, EmptyState, ErrorState, ListRow, MessChips, Pill, SearchField, StaleBanner } from "../ui/components";
import { colors, space } from "../ui/theme";
import { AddStudentSheet } from "./ManageStudent";
import type { OnlyFilter, StatusFilter } from "./students.api";
import { useDebounced, useStudentList } from "./students.queries";
import { emptyListMessage, FILTERS, STATUS } from "./view";

export function StudentRow({ student, onPress }: { student: StudentResponse; onPress: () => void }) {
  return (
    <ListRow
      title={student.name}
      subtitle={formatPhone(student.phone)}
      accessibilityLabel={`Open ${student.name}`}
      leading={<Avatar name={student.name} />}
      onPress={onPress}
      trailing={
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <Pill text={STATUS[student.status].label} tone={STATUS[student.status].tone} />
          {student.status === "ACTIVE" ? <Pill text={student.whatsappConfirmed ? "WhatsApp ✓" : "No WhatsApp"} tone={student.whatsappConfirmed ? "success" : "neutral"} /> : null}
        </View>
      }
    />
  );
}

export default function StudentsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<StatusFilter>("active");
  const [only, setOnly] = useState<OnlyFilter>(null);
  const [adding, setAdding] = useState(false);
  const canManage = can(active.role, PERMISSIONS.STUDENTS_MANAGE) && active.messStatus === "ACTIVE";
  const q = useDebounced(text.trim());
  const list = useStudentList(active.messId, q, status, only);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  // keepPreviousData shows the previous filter's list while a new one loads. If that request FAILS those rows must not
  // pass for the new filter: only data from this very filter counts as 'earlier data'.
  const failedFresh = list.isError && (!list.data || list.isPlaceholderData);
  const stale = list.isError && !!list.data && !list.isPlaceholderData;

  const header = (
    <View style={{ gap: space.md, paddingBottom: space.sm }}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {canManage ? (
        <ChipRow>
          <Button label="Add student" onPress={() => setAdding(true)} />
          <Button label="Joining QR" variant="secondary" onPress={() => router.push("/students/joining")} />
          <Button label="Import file" variant="secondary" onPress={() => router.push("/students/import")} />
        </ChipRow>
      ) : null}
      {adding ? <AddStudentSheet messId={active.messId} onClose={() => setAdding(false)} /> : null}
      <SearchField label="Search students" placeholder="Search by name or phone" value={text} onChangeText={setText} clearButtonMode="while-editing" />
      <View style={s.chips}>
        {FILTERS.map((f) => (
          <Chip key={f.value} label={f.label} on={!only && status === f.value} accessibilityLabel={`Show ${f.label}`} onPress={() => (setOnly(null), setStatus(f.value))} />
        ))}
        <Chip label="No WhatsApp yet" on={only === "unconfirmed"} onPress={() => (setStatus("active"), setOnly(only === "unconfirmed" ? null : "unconfirmed"))} />
        <Chip label="No plan" on={only === "noplan"} onPress={() => (setStatus("active"), setOnly(only === "noplan" ? null : "noplan"))} />
      </View>
      {stale ? <StaleBanner onRetry={() => void (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch())} busy={list.isFetching} /> : null}
      {list.data && !failedFresh ? <Text style={s.muted}>{total === 1 ? "1 student" : `${total} students`}</Text> : null}
    </View>
  );

  let empty = null;
  if (list.isPending) empty = <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} />;
  else if (failedFresh)
    empty = (
      <ErrorState title="Could not load students" message={describeError(list.error).message} requestId={describeError(list.error).requestId} onRetry={() => void list.refetch()} />
    );
  else empty = <EmptyState art="emptyPlate" text={emptyListMessage(q, status)} />;

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={s.content}
      data={failedFresh ? [] : items}
      keyExtractor={(st) => st.id}
      renderItem={({ item }) => <StudentRow student={item} onPress={() => router.push({ pathname: "/students/[studentId]", params: { studentId: item.id, messId: active.messId } })} />}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator color={colors.brand600} style={{ margin: 12 }} /> : list.hasNextPage ? <Button label="Load more" variant="secondary" onPress={() => void list.fetchNextPage()} /> : undefined}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
      }}
      refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isFetchingNextPage} onRefresh={() => void list.refetch()} colors={[colors.brand600]} />}
      keyboardShouldPersistTaps="handled"
    />
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  muted: { fontSize: 13, color: colors.muted },
});
