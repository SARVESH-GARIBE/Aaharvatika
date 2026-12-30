import { useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { PERMISSIONS } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import type { StudentResponse } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatPhone } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { ExportSheet } from "../ui/ExportSheet";
import { Avatar, Button, Chip, EmptyState, ErrorState, ListRow, MessChips, Pill, SearchField, StaleBanner } from "../ui/components";
import { colors, space } from "../ui/theme";
import type { StatusFilter } from "./students.api";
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
  const [exporting, setExporting] = useState(false);
  const [unclassified, setUnclassified] = useState(false);
  const canManage = can(active.role, PERMISSIONS.STUDENTS_MANAGE);
  const q = useDebounced(text.trim());
  const list = useStudentList(active.messId, q, status, unclassified);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  // keepPreviousData shows the previous filter's list while a new one loads. If that request FAILS those rows must not
  // pass for the new filter: only data from this very filter counts as 'earlier data'.
  const failedFresh = list.isError && (!list.data || list.isPlaceholderData);
  const stale = list.isError && !!list.data && !list.isPlaceholderData;

  const header = (
    <View style={{ gap: space.md, paddingBottom: space.sm }}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button label="Scan register" onPress={() => router.push("/students/import")} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Export" variant="secondary" onPress={() => setExporting(true)} />
        </View>
      </View>
      <SearchField label="Search students" placeholder="Search by name or phone" value={text} onChangeText={setText} clearButtonMode="while-editing" />
      <View style={s.chips}>
        {FILTERS.map((f) => (
          <Chip key={f.value} label={f.label} on={status === f.value && !unclassified} accessibilityLabel={`Show ${f.label}`} onPress={() => (setUnclassified(false), setStatus(f.value))} />
        ))}
      </View>
      {canManage && (list.data?.pages[0]?.unclassified ?? 0) > 0 ? (
        <Chip
          label={`Meal service not chosen yet (${list.data?.pages[0]?.unclassified})`}
          on={unclassified}
          accessibilityLabel="Show students with no meal service chosen"
          onPress={() => {
            setStatus("active");
            setUnclassified((v) => !v);
          }}
        />
      ) : null}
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
    <>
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
    {exporting ? (
      <ExportSheet
        title="Export students"
        describe={`${FILTERS.find((f) => f.value === status)?.label ?? "Active"} students${q ? ` matching “${q}”` : ""}, with their mobile numbers. Anyone who opens the file can see these numbers: share it carefully.`}
        path={`/messes/${encodeURIComponent(active.messId)}/students/export`}
        query={{ status, ...(q ? { q } : {}) }}
        baseName="students"
        onClose={() => setExporting(false)}
      />
    ) : null}
    </>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  muted: { fontSize: 13, color: colors.muted },
});
