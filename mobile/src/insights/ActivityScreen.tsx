import { useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { useRouter } from "expo-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ACTIVITY_CATEGORIES, PERMISSIONS, type ActivityCategory, type ActivityResponse } from "@aaharvatika/shared";
import { api } from "../api/client";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { formatTimeIn } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, MessChips } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";

const CATEGORY: Record<ActivityCategory, string> = {
  students: "Students",
  whatsapp: "WhatsApp",
  menus: "Menus",
  meals: "Meals",
  billing: "Billing",
  closures: "Closures",
  inventory: "Inventory",
  mess: "Mess",
};

const actionLabel = (action: string) => {
  const text = action.replace(/[._]/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

function detailText(key: string, value: string | number | boolean) {
  const paise = key.endsWith("Paise") && typeof value === "number";
  const name = (paise ? key.slice(0, -5) : key).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const shown = paise ? formatPaise(value) : typeof value === "boolean" ? (value ? "yes" : "no") : String(value);
  return `${name}: ${shown}`;
}

/** What was done in this mess, by whom and when. Read-only, newest first. */
export default function ActivityScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const allowed = can(active.role, PERMISSIONS.AUDIT_VIEW);
  const [category, setCategory] = useState<ActivityCategory | "">("");
  const log = useInfiniteQuery({
    queryKey: ["mess", active.messId, "activity", category],
    enabled: allowed,
    queryFn: ({ pageParam, signal }) =>
      api<ActivityResponse>(`/messes/${encodeURIComponent(active.messId)}/activity`, { query: { category: category || undefined, before: pageParam ?? undefined }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  const timeZone = log.data?.pages[0]?.timeZone ?? "UTC";
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {!allowed ? <Body tone="muted">Your role cannot see the activity log.</Body> : null}
      <ChipRow>
        <Chip label="Everything" on={category === ""} onPress={() => setCategory("")} />
        {ACTIVITY_CATEGORIES.map((c) => (
          <Chip key={c} label={CATEGORY[c]} on={category === c} onPress={() => setCategory(c)} />
        ))}
      </ChipRow>
      {allowed && log.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {log.isError ? <Body tone="error">{describeError(log.error).message}</Body> : null}
      {log.data && items.length === 0 ? <EmptyState text="Nothing recorded yet." /> : null}
      {items.map((e) => (
        <Card key={e.id} label={actionLabel(e.action)}>
          <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`${actionLabel(e.action)}${e.studentName ? ` · ${e.studentName}` : ""}`}</Text>
          <Text style={{ color: colors.muted }}>{`${e.actorName ? `by ${e.actorName}` : "by the system"} · ${formatDay(e.at)}, ${formatTimeIn(e.at, timeZone)}`}</Text>
          {Object.keys(e.details).length ? <Text style={{ color: colors.muted }}>{Object.entries(e.details).map(([k, v]) => detailText(k, v)).join(" · ")}</Text> : null}
          {e.studentId ? <Button label="Open student" variant="secondary" onPress={() => router.push({ pathname: "/students/[studentId]", params: { studentId: e.studentId!, messId: active.messId } })} /> : null}
        </Card>
      ))}
      {log.hasNextPage ? <Button label="Show older" variant="secondary" busy={log.isFetchingNextPage} onPress={() => void log.fetchNextPage()} /> : null}
    </Page>
  );
}
