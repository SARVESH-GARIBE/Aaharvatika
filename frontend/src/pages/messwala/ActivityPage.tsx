import { ACTIVITY_CATEGORIES, PERMISSIONS, type ActivityCategory, type ActivityEntry, type ActivityResponse } from "@aaharvatika/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { formatInstantIn, Select } from "../../features/billing/ui";
import { formatPaise } from "../../features/billing/money";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const CATEGORY: Record<ActivityCategory, string> = {
  students: "Students",
  whatsapp: "WhatsApp",
  menus: "Menus and meal types",
  meals: "Meal passes, collections and shortages",
  billing: "Billing and payments",
  closures: "Closures and holidays",
  inventory: "Inventory",
  mess: "Mess",
};

/** "payment.recorded" → "Payment recorded"; "meal_collection.voided" → "Meal collection voided". */
export function actionLabel(action: string): string {
  const text = action.replace(/[._]/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "amountPaise" → "Amount: ₹123.00"; "startsOn" → "Starts on: 2026-12-01". */
export function detailText(key: string, value: string | number | boolean): string {
  const paise = key.endsWith("Paise") && typeof value === "number";
  const name = (paise ? key.slice(0, -5) : key).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const shown = paise ? formatPaise(value) : typeof value === "boolean" ? (value ? "yes" : "no") : String(value);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${shown}`;
}

/**
 * Messwala only (`audit:view`): what was done in this mess, by whom and when (dashboard spec S8). Read-only, newest
 * first, in pages. Shows the student concerned and simple details; never IP addresses, phone numbers or secrets.
 */
export function ActivityPage() {
  const { membership } = useMess();
  const { messId } = membership;
  const allowed = can(membership.role, PERMISSIONS.AUDIT_VIEW);
  const [category, setCategory] = useState<ActivityCategory | "">("");
  const log = useInfiniteQuery({
    queryKey: ["mess", messId, "activity", category || "all"],
    queryFn: ({ pageParam, signal }) =>
      api<ActivityResponse>(`/messes/${encodeURIComponent(messId)}/activity`, { query: { category: category || undefined, before: pageParam ?? undefined }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: allowed,
  });

  if (!allowed) return <Alert tone="info">Your role cannot see the activity log.</Alert>;
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  const timeZone = log.data?.pages[0]?.timeZone ?? "UTC";

  return (
    <div className="space-y-5">
      <PageHeader title="Activity" />
      <div className="max-w-56">
        <Select
          label="Show"
          value={category}
          onChange={(v) => setCategory(v as ActivityCategory | "")}
          options={[{ value: "", label: "Everything" }, ...ACTIVITY_CATEGORIES.map((c) => ({ value: c, label: CATEGORY[c] }))]}
        />
      </div>
      {log.isPending ? (
        <ListSkeleton label="Loading activity…" rows={4} />
      ) : log.isError ? (
        <>
          <Alert tone="error">{describeError(log.error).message}</Alert>
          <Button onClick={() => void log.refetch()}>Try again</Button>
        </>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-600">Nothing recorded yet.</p>
      ) : (
        <>
          <ul aria-label="Activity" className="divide-y divide-line rounded-xl border border-line bg-white shadow-card">
            {items.map((e) => (
              <Row key={e.id} entry={e} timeZone={timeZone} messId={messId} />
            ))}
          </ul>
          {log.hasNextPage ? (
            <Button loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
              Show older
            </Button>
          ) : null}
          {log.isFetchNextPageError ? <p className="text-sm text-red-800">Could not load older entries. Try again.</p> : null}
        </>
      )}
    </div>
  );
}

/** One compact line: what happened, to whom, by whom, when; details on one truncated line (full text on hover). */
function Row({ entry: e, timeZone, messId }: { entry: ActivityEntry; timeZone: string; messId: string }) {
  const details = Object.entries(e.details).map(([k, v]) => detailText(k, v)).join(" · ");
  return (
    <li className="px-4 py-2.5 text-sm transition-colors hover:bg-canvas/60">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-semibold text-charcoal">{actionLabel(e.action)}</span>
        {e.studentId && e.studentName ? (
          <Link to={`/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(e.studentId)}`} className="font-medium text-brand-700 hover:underline">
            {e.studentName}
          </Link>
        ) : null}
        <span className="text-xs text-slate-500">{e.actorName ? `by ${e.actorName}` : "by the system"}</span>
        <span className="ml-auto whitespace-nowrap text-xs tabular-nums text-slate-500">{formatInstantIn(e.at, timeZone)}</span>
      </div>
      {details ? (
        <p title={details} className="mt-0.5 truncate text-xs text-slate-500">
          {details}
        </p>
      ) : null}
    </li>
  );
}
