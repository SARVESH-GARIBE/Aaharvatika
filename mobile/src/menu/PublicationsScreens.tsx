import { useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { PERMISSIONS, type MealVersionResponse, type PublicationSummaryResponse } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, EmptyState, ListRow, MessChips, Pill } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import * as api from "./publications.api";

const counts = (p: PublicationSummaryResponse) =>
  p.kind === "PUBLISH" ? `${p.createdCount} published · ${p.unchangedCount} unchanged · ${p.skippedCount} skipped` : `${p.createdCount} withdrawn · ${p.skippedCount} skipped`;
const title = (p: PublicationSummaryResponse) => `${p.kind === "PUBLISH" ? "Published" : "Withdrawn"}: ${formatDay(p.from)} – ${formatDay(p.to)}`;

export function PublicationsScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const allowed = can(active.role, PERMISSIONS.MENUS_MANAGE) && active.messStatus === "ACTIVE";
  const list = useInfiniteQuery({
    queryKey: ["mess", active.messId, "publications"],
    enabled: allowed,
    queryFn: ({ pageParam, signal }) => api.listPublications(active.messId, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const seen = pages.reduce((n, p) => n + p.items.length, 0);
      return seen < last.total ? seen : undefined;
    },
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {!allowed ? <Body tone="muted">History needs an active mess that you manage.</Body> : null}
      {allowed && list.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {list.isError ? <Body tone="error">{describeError(list.error).message}</Body> : null}
      {list.data && items.length === 0 ? <EmptyState text="Nothing published yet." /> : null}
      {items.map((p) => (
        <ListRow
          key={p.id}
          title={title(p)}
          subtitle={`${formatDay(p.createdAt)}${p.publishedByName ? ` · ${p.publishedByName}` : ""} · ${counts(p)}`}
          onPress={() => router.push({ pathname: "/menu/publication", params: { publicationId: p.id } })}
        />
      ))}
      {list.hasNextPage ? <Button label="Load more" variant="secondary" busy={list.isFetchingNextPage} onPress={() => void list.fetchNextPage()} /> : null}
    </Page>
  );
}

export function PublicationScreen() {
  const { publicationId = "" } = useLocalSearchParams<{ publicationId: string }>();
  const { active } = useActiveMess();
  const router = useRouter();
  const q = useQuery({ queryKey: ["mess", active.messId, "publication", publicationId], queryFn: ({ signal }) => api.getPublication(active.messId, publicationId, signal) });
  const p = q.data;
  return (
    <Page>
      {q.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {p ? (
        <>
          <Card title={title(p)}>
            <Body tone="muted">{`${formatDay(p.createdAt)}${p.publishedByName ? ` by ${p.publishedByName}` : ""} · ${counts(p)}`}</Body>
            {p.kind === "PUBLISH" ? <Body tone="muted">{`${p.templateName ? `Template: ${p.templateName}` : "No template"} · ${p.closedDays === "include" ? "Closed days included" : "Closed days skipped"}`}</Body> : null}
            {p.changeNote ? <Body>{`Change note: ${p.changeNote}`}</Body> : null}
          </Card>
          {p.meals.map((m) => (
            <ListRow
              key={`${m.date}|${m.mealTypeId}`}
              title={`${m.mealTypeName} · ${formatDay(m.date)}`}
              subtitle={`Version ${m.version}${m.state === "WITHDRAWN" ? " · withdrawn" : ""}`}
              onPress={() => router.push({ pathname: "/menu/history", params: { date: m.date, mealTypeId: m.mealTypeId, version: String(m.version) } })}
            />
          ))}
        </>
      ) : null}
    </Page>
  );
}

const line = (i: MealVersionResponse["items"][number]) => `${i.name}${i.description ? ` — ${i.description}` : ""}${i.note ? ` (${i.note})` : ""}`;

/** Every version of one meal on one date, what each served, and what changed between two of them. */
export function MealHistoryScreen() {
  const params = useLocalSearchParams<{ date: string; mealTypeId: string; version?: string }>();
  const date = params.date ?? "";
  const mealTypeId = params.mealTypeId ?? "";
  const { active } = useActiveMess();
  const [selected, setSelected] = useState<number | null>(params.version ? Number(params.version) : null);
  const [compare, setCompare] = useState<number | null>(null);
  const key = ["mess", active.messId, "meal-versions", date, mealTypeId] as const;
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => api.listMealVersions(active.messId, date, mealTypeId, signal) });
  const version = (n: number | null) => ({
    queryKey: [...key, n],
    enabled: n !== null,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.getMealVersion(active.messId, date, mealTypeId, n!, signal),
  });
  const a = useQuery(version(selected));
  const b = useQuery(version(compare));
  const v = a.data;
  const other = compare !== null ? b.data : undefined;
  const others = list.data?.items.filter((x) => x.state === "PUBLISHED" && x.version !== selected) ?? [];

  // Added and removed are worked out from the older to the newer version.
  const [older, newer] = v && other ? (v.version < other.version ? [v, other] : [other, v]) : [undefined, undefined];
  const before = new Set(older?.items.map(line));
  const after = new Set(newer?.items.map(line));
  const added = newer?.items.map(line).filter((l) => !before.has(l)) ?? [];
  const removed = older?.items.map(line).filter((l) => !after.has(l)) ?? [];

  return (
    <Page>
      <Body tone="muted">{formatDay(date)}</Body>
      {list.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {list.isError ? <Body tone="error">{describeError(list.error).message}</Body> : null}
      {list.data?.items.length === 0 ? <EmptyState text="Nothing has been published for this meal on this date." /> : null}
      {list.data?.items.map((x) => (
        <ListRow
          key={x.version}
          title={`Version ${x.version}${x.state === "WITHDRAWN" ? " · withdrawn" : ""}`}
          subtitle={`${formatDay(x.publishedAt)}${x.publishedByName ? ` · ${x.publishedByName}` : ""}`}
          selected={x.version === selected}
          onPress={() => (setSelected(x.version), setCompare(null))}
        />
      ))}
      {a.isError ? <Body tone="error">{describeError(a.error).message}</Body> : null}
      {v ? (
        <Card title={`${v.mealTypeName} · version ${v.version}`}>
          {v.state === "WITHDRAWN" ? <Pill text="Withdrawn" tone="danger" /> : v.items.map((i) => <Text key={i.id} style={{ color: colors.charcoal }}>{`• ${line(i)}`}</Text>)}
          {v.note ? <Body tone="muted">{`Note: ${v.note}`}</Body> : null}
          {v.changeNote ? <Body tone="muted">{`Change note: ${v.changeNote}`}</Body> : null}
          {v.state === "PUBLISHED" && others.length ? (
            <>
              <Body tone="muted">Compare with</Body>
              <ChipRow>
                {others.map((o) => (
                  <Chip key={o.version} label={`Version ${o.version}`} on={compare === o.version} accessibilityLabel={`Compare with version ${o.version}`} onPress={() => setCompare(compare === o.version ? null : o.version)} />
                ))}
              </ChipRow>
            </>
          ) : null}
        </Card>
      ) : null}
      {older && newer ? (
        <Card title={`Version ${older.version} → version ${newer.version}`}>
          {added.length === 0 && removed.length === 0 ? <Body>Same items.</Body> : null}
          {added.map((l) => (
            <Text key={`+${l}`} style={{ color: colors.success600 }}>{`Added: ${l}`}</Text>
          ))}
          {removed.map((l) => (
            <Text key={`-${l}`} style={{ color: colors.danger }}>{`Removed: ${l}`}</Text>
          ))}
        </Card>
      ) : null}
    </Page>
  );
}
