import { ACTIVITY_CATEGORIES, PERMISSIONS, type ActivityCategory, type ActivityEntry, type ActivityResponse } from "@aaharvatika/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type ComponentType, type SVGProps } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ActivityIcon, BookIcon, BoxIcon, CalendarIcon, ChatIcon, ClipboardCheckIcon, SettingsIcon, UsersIcon, WalletIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { BillingHeader, groupHeader, listShell, Panel } from "../../features/billing/look";
import { formatPaise } from "../../features/billing/money";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** Label, colour (text, tile) and icon per category. The order is the chips' order. */
const CATEGORY: Record<ActivityCategory, { label: string; text: string; tile: string; icon: Icon }> = {
  billing: { label: "Billing and payments", text: "text-[#3b4a7a]", tile: "bg-[#eef0f7]", icon: WalletIcon },
  meals: { label: "Meal passes, collections and shortages", text: "text-brand-700", tile: "bg-brand-50", icon: ClipboardCheckIcon },
  students: { label: "Students", text: "text-[#5b4636]", tile: "bg-[#f3ece2]", icon: UsersIcon },
  menus: { label: "Menus and meal types", text: "text-[#845a15]", tile: "bg-[#fdf6e9]", icon: BookIcon },
  inventory: { label: "Inventory", text: "text-[#3f6b3a]", tile: "bg-[#e3efe0]", icon: BoxIcon },
  whatsapp: { label: "WhatsApp", text: "text-[#3b4a7a]", tile: "bg-[#eef0f7]", icon: ChatIcon },
  closures: { label: "Closures and holidays", text: "text-[#845a15]", tile: "bg-[#fdf6e9]", icon: CalendarIcon },
  mess: { label: "Mess", text: "text-[#5b524a]", tile: "bg-[#f3ece2]", icon: SettingsIcon },
};
const ORDER = (Object.keys(CATEGORY) as ActivityCategory[]).filter((c) => (ACTIVITY_CATEGORIES as readonly string[]).includes(c));
const DOT: Record<ActivityCategory, string> = {
  billing: "bg-[#3b4a7a]",
  meals: "bg-brand-600",
  students: "bg-[#8a7262]",
  menus: "bg-[#c08a2e]",
  inventory: "bg-[#3f6b3a]",
  whatsapp: "bg-[#6b7bb0]",
  closures: "bg-[#e0b25c]",
  mess: "bg-[#9a8f84]",
};

/** The same action prefixes the server filters by, so each entry gets its category's look. */
const PREFIXES: Record<ActivityCategory, string[]> = {
  students: ["member.", "students."],
  whatsapp: ["whatsapp."],
  menus: ["meal_type.", "meal_service_window.", "menu_template.", "menu_settings.", "menu_override.", "menu."],
  meals: ["meal_pass.", "meal.", "meal_collection.", "shortage."],
  billing: ["billing_policy.", "billing_plan.", "billing_item.", "billing_cycle.", "billing.", "subscription.", "payment.", "refund.", "ledger.", "meal_adjustment."],
  closures: ["closure.", "weekly_off."],
  inventory: ["inventory."],
  mess: ["mess."],
};
export function categoryOf(action: string): ActivityCategory | null {
  return ORDER.find((c) => PREFIXES[c].some((p) => action.startsWith(p))) ?? null;
}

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

/** The entry's day in the mess's time zone (YYYY-MM-DD) and its time ("12:52 pm"). */
const dayIn = (iso: string, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const timeIn = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
function dayHeading(day: string, today: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const long = d.toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) });
  const t = new Date(`${today}T00:00:00Z`);
  const diff = Math.round((t.getTime() - d.getTime()) / 86_400_000);
  return diff === 0 ? `Today · ${long}` : diff === 1 ? `Yesterday · ${long}` : long;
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
  const today = dayIn(new Date().toISOString(), timeZone);
  const days: Array<{ day: string; entries: ActivityEntry[] }> = [];
  for (const e of items) {
    const day = dayIn(e.at, timeZone);
    const last = days.at(-1);
    if (last && last.day === day) last.entries.push(e);
    else days.push({ day, entries: [e] });
  }

  return (
    <div className="space-y-5">
      <BillingHeader title="Activity log" description="Everything done in this mess, who did it and when. Newest first." />
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {[{ value: "" as const, label: "Everything" }, ...ORDER.map((c) => ({ value: c, label: CATEGORY[c].label }))].map((o) => {
          const on = category === o.value;
          return (
            <button
              key={o.value || "all"}
              type="button"
              aria-pressed={on}
              onClick={() => setCategory(o.value)}
              className={`inline-flex min-h-10 items-center gap-2 rounded-full border px-3.5 text-[0.8125rem] transition-colors ${on ? "border-[#efc0b3] bg-brand-50 font-semibold text-brand-700" : "border-[#efe6da] bg-white font-medium text-[#5b524a] hover:text-charcoal"}`}
            >
              {o.value ? <span aria-hidden="true" className={`size-2 rounded-full ${DOT[o.value]}`} /> : null}
              {o.label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          {log.isPending ? (
            <ListSkeleton label="Loading activity…" rows={4} />
          ) : log.isError ? (
            <>
              <Alert tone="error">{describeError(log.error).message}</Alert>
              <Button onClick={() => void log.refetch()}>Try again</Button>
            </>
          ) : items.length === 0 ? (
            <p className="rounded-3xl border border-[#efe6da] bg-white px-5 py-8 text-center text-sm text-[#6b6158]">Nothing recorded yet.</p>
          ) : (
            <>
              <div aria-label="Activity" role="list" className={listShell}>
                {days.map((d) => (
                  <div key={d.day} role="listitem" className="divide-y divide-[#f3ece2]">
                    <h2 className={groupHeader}>{dayHeading(d.day, today)}</h2>
                    <ul aria-label={dayHeading(d.day, today)} className="divide-y divide-[#f3ece2]">
                      {d.entries.map((e) => (
                        <Row key={e.id} entry={e} timeZone={timeZone} messId={messId} />
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
              {log.hasNextPage ? (
                <div className="flex justify-center">
                  <Button loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
                    Show older
                  </Button>
                </div>
              ) : null}
              {log.isFetchNextPageError ? <p className="text-sm text-red-800">Could not load older entries. Try again.</p> : null}
            </>
          )}
        </div>

        <aside className="space-y-5">
          {items.length > 0 ? <OnThisPage items={items} /> : null}
          <Panel title="What the log keeps" tone="cream">
            <p className="text-sm leading-relaxed text-[#5b524a]">
              Who did what and when, the student concerned, and simple details like amounts and reasons. It never shows phone numbers, email addresses, passwords or IP addresses. Entries
              cannot be changed or deleted.
            </p>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function OnThisPage({ items }: { items: ActivityEntry[] }) {
  const counts = new Map<ActivityCategory | null, number>();
  for (const e of items) {
    const c = categoryOf(e.action);
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const other = counts.get(null) ?? 0;
  return (
    <Panel title="On this page">
      <dl aria-label="Entries on this page by kind" className="text-sm">
        {ORDER.filter((c) => counts.get(c)).map((c) => (
          <div key={c} className="flex items-center gap-2.5 border-b border-[#f3ece2] py-2 last:border-b-0">
            <span aria-hidden="true" className={`size-2.5 rounded-[3px] ${DOT[c]}`} />
            <dt className="mr-auto text-[#5b524a]">{CATEGORY[c].label}</dt>
            <dd className="font-semibold tabular-nums">{counts.get(c)}</dd>
          </div>
        ))}
        {other ? (
          <div className="flex items-center gap-2.5 py-2">
            <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-[#d6cbbd]" />
            <dt className="mr-auto text-[#5b524a]">Other</dt>
            <dd className="font-semibold tabular-nums">{other}</dd>
          </div>
        ) : null}
      </dl>
      <p className="mt-2 text-xs text-[#6b6158]">Counts the {items.length} loaded {items.length === 1 ? "entry" : "entries"}. Show older to count more.</p>
    </Panel>
  );
}

/** One entry: what happened, to whom, the details as chips; when and by whom on the right. */
function Row({ entry: e, timeZone, messId }: { entry: ActivityEntry; timeZone: string; messId: string }) {
  const c = categoryOf(e.action);
  const look = c ? CATEGORY[c] : { text: "text-[#5b524a]", tile: "bg-[#f3ece2]", icon: ActivityIcon };
  const I = look.icon;
  const details = Object.entries(e.details).map(([k, v]) => detailText(k, v));
  return (
    <li className="flex items-start gap-3 px-4 py-3.5 text-sm sm:px-5">
      <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-xl ${look.tile} ${look.text}`}>
        <I className="size-[1.125rem]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-charcoal">{actionLabel(e.action)}</span>
          {e.studentId && e.studentName ? (
            <Link to={`/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(e.studentId)}`} className="font-medium text-brand-700 hover:underline">
              {e.studentName}
            </Link>
          ) : null}
        </p>
        {details.length ? (
          <ul aria-label="Details" className="mt-1.5 flex flex-wrap gap-1.5">
            {details.map((d) => (
              <li key={d} className="max-w-full truncate rounded-full bg-[#f8f3ec] px-2.5 py-0.5 text-xs text-[#5b524a]" title={d}>
                {d}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="w-[6.5rem] shrink-0 text-right sm:w-auto sm:max-w-[16rem]">
        <p className="text-xs font-semibold tabular-nums text-charcoal">{timeIn(e.at, timeZone)}</p>
        <p className="mt-0.5 text-xs text-[#6b6158]">{e.actorName ? `by ${e.actorName}` : "by the system"}</p>
      </div>
    </li>
  );
}
