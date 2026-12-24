import type { NotificationView } from "@aaharvatika/shared";
import { useState, type ComponentType, type SVGProps } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { AlertIcon, BellIcon, BoxIcon, CalendarIcon, ChatIcon, CheckIcon, ClipboardCheckIcon, UsersIcon, WalletIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { BillingHeader, FilterTile, Panel } from "../billing/look";
import { describeError } from "../../lib/errors";
import { useOpenNotification } from "./NotificationBell";
import { itemsOf, unreadOf, useMarkNotificationsRead, useNotifications } from "./notifications.queries";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
type Kind = "money" | "meals" | "stock" | "whatsapp" | "students";

/** Groups of the server's notification kinds; a kind not listed here shows under "All kinds" only. */
const KINDS: Record<Kind, { label: string; kinds: string[]; text: string; tile: string; dot: string; icon: Icon }> = {
  money: { label: "Money", kinds: ["payment", "refund", "payment_duplicate", "cycle_closed", "billing_update_failed"], text: "text-[#3f6b3a]", tile: "bg-[#e3efe0]", dot: "bg-[#3f6b3a]", icon: WalletIcon },
  meals: { label: "Meals and menus", kinds: ["shortage_reported", "menu_published", "menu_withdrawn"], text: "text-brand-700", tile: "bg-brand-50", dot: "bg-brand-600", icon: ClipboardCheckIcon },
  stock: { label: "Stock", kinds: ["inventory_low", "inventory_expiry"], text: "text-[#845a15]", tile: "bg-[#fdf6e9]", dot: "bg-[#c08a2e]", icon: BoxIcon },
  whatsapp: { label: "WhatsApp", kinds: ["whatsapp_failed"], text: "text-[#3b4a7a]", tile: "bg-[#eef0f7]", dot: "bg-[#3b4a7a]", icon: ChatIcon },
  students: { label: "Students and closures", kinds: ["student_enrolled", "students_imported", "closure_created", "closure_lifted", "weekly_off_created", "weekly_off_ended"], text: "text-[#5b4636]", tile: "bg-[#f3ece2]", dot: "bg-[#9a8f84]", icon: UsersIcon },
};
const KIND_ORDER = Object.keys(KINDS) as Kind[];
const kindOf = (n: NotificationView): Kind | null => KIND_ORDER.find((k) => KINDS[k].kinds.includes(n.kind)) ?? null;

/** What the link opens, in words. */
const OPEN_TEXT: Record<string, string> = {
  shortage_reported: "Open shortages",
  payment: "Open account",
  refund: "Open account",
  payment_duplicate: "Open account",
  cycle_closed: "Open billing",
  billing_update_failed: "Open billing",
  whatsapp_failed: "Open WhatsApp",
  inventory_low: "Open inventory",
  inventory_expiry: "Open inventory",
  student_enrolled: "Open student",
  students_imported: "Open students",
  menu_published: "Open menu",
  menu_withdrawn: "Open menu",
  closure_created: "Open closures",
  closure_lifted: "Open closures",
  weekly_off_created: "Open closures",
  weekly_off_ended: "Open closures",
};

const urgent = (n: NotificationView) => n.severity === "CRITICAL" || n.severity === "WARNING";
const needsYou = (n: NotificationView) => urgent(n) && !n.read;
const SEVERITY_TAG = { CRITICAL: { label: "Urgent", tone: "bg-brand-50 text-brand-700" }, WARNING: { label: "Check soon", tone: "bg-[#fdf6e9] text-[#845a15]" } } as const;

type Show = "all" | "unread" | "attention" | "money";

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
function dayHeading(day: string, now = new Date()): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const long = date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", ...(y === now.getFullYear() ? {} : { year: "numeric" }) });
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today.getTime() - date.getTime()) / 86_400_000);
  return diff === 0 ? `Today · ${long}` : diff === 1 ? `Yesterday · ${long}` : long;
}
const timeText = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });

/**
 * The full history for one person in one mess: tiles to narrow it (unread, needs attention, money in), kinds, the
 * list by day, mark one or all read, load older. `kitchen` drops the money tile and the messwala's topics.
 */
export function NotificationCentre({ messId, description, kitchen = false }: { messId: string; description?: string; kitchen?: boolean }) {
  const list = useNotifications(messId);
  const mark = useMarkNotificationsRead(messId);
  const open = useOpenNotification(messId);
  const [show, setShow] = useState<Show>("all");
  const [kind, setKind] = useState<Kind | "all">("all");
  const unread = unreadOf(list.data);
  const all = itemsOf(list.data);
  const attention = all.filter(needsYou);
  const money = all.filter((n) => kindOf(n) === "money");
  const present = KIND_ORDER.filter((k) => all.some((n) => kindOf(n) === k));
  const items = all.filter((n) => {
    if (kind !== "all" && kindOf(n) !== kind) return false;
    if (show === "unread") return !n.read;
    if (show === "attention") return needsYou(n);
    if (show === "money") return kindOf(n) === "money";
    return true;
  });
  const days: Array<{ day: string; items: NotificationView[] }> = [];
  for (const n of items) {
    const day = localDay(n.createdAt);
    const last = days.at(-1);
    if (last && last.day === day) last.items.push(n);
    else days.push({ day, items: [n] });
  }
  const pick = (s: Show) => setShow((now) => (now === s && s !== "all" ? "all" : s));

  return (
    <div className="space-y-5">
      <BillingHeader
        title="Notifications"
        description={description ?? (unread ? `${unread} unread${attention.length ? ` · ${attention.length} need your attention` : ""}` : "Everything is read.")}
        actions={
          <button type="button" disabled={unread === 0 || mark.isPending} onClick={() => mark.mutate("all")} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#efe6da] bg-white px-[1.125rem] text-sm font-semibold text-charcoal hover:border-brand-200 disabled:text-[#b5aba0] disabled:hover:border-[#efe6da]">
            <CheckIcon className="size-4" aria-hidden="true" />
            Mark all as read
          </button>
        }
      />

      <div role="group" aria-label="Show" className={`grid grid-cols-2 gap-3.5 ${kitchen ? "lg:grid-cols-3" : "lg:grid-cols-4"}`}>
        <FilterTile label="Everything" value={all.length} icon={BellIcon} tone="stone" picked={show === "all"} onPick={() => pick("all")} />
        <FilterTile label="Unread" value={unread} icon={BellIcon} tone="brand" picked={show === "unread"} onPick={() => pick("unread")} />
        <FilterTile label="Need attention" value={attention.length} icon={AlertIcon} tone="amber" picked={show === "attention"} onPick={() => pick("attention")} />
        {kitchen ? null : <FilterTile label="Money in" value={money.length} icon={WalletIcon} tone="leaf" picked={show === "money"} onPick={() => pick("money")} />}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3.5">
          {present.length > 1 ? (
            <div role="group" aria-label="Kind" className="flex flex-wrap gap-2">
              {[{ value: "all" as const, label: "All kinds" }, ...present.map((k) => ({ value: k, label: KINDS[k].label }))].map((o) => {
                const on = kind === o.value;
                return (
                  <button key={o.value} type="button" aria-pressed={on} onClick={() => setKind(o.value)} className={`inline-flex min-h-[2.375rem] items-center gap-2 rounded-full border px-3.5 text-[0.8125rem] transition-colors ${on ? "border-[#efc0b3] bg-brand-50 font-semibold text-brand-700" : "border-[#efe6da] bg-white font-medium text-[#5b524a] hover:text-charcoal"}`}>
                    {o.value !== "all" ? <span aria-hidden="true" className={`size-2 rounded-full ${KINDS[o.value].dot}`} /> : null}
                    {o.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {mark.isError ? <Alert tone="error">{describeError(mark.error).message}</Alert> : null}
          {list.isPending ? (
            <ListSkeleton label="Loading notifications" />
          ) : list.isError ? (
            <Alert tone="error">{describeError(list.error).message}</Alert>
          ) : items.length === 0 ? (
            <div className="rounded-[1.75rem] border border-[#efe6da] bg-white px-6 py-12 text-center">
              <p className="font-display text-[1.375rem] font-semibold">{all.length === 0 ? "No notifications yet" : show === "unread" ? "Nothing unread" : "You're all caught up"}</p>
              <p className="mt-1.5 text-sm text-[#6b6158]">{all.length === 0 ? "New notifications appear here as things happen in the mess." : "Nothing here matches. New notifications appear at the top."}</p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[1.75rem] border border-[#efe6da] bg-white">
              {days.map((d) => (
                <div key={d.day}>
                  <h2 className="border-b border-[#f3ece2] bg-cream px-[1.375rem] py-2 font-display text-[0.9375rem] font-semibold text-brand-700">{dayHeading(d.day)}</h2>
                  <ul aria-label={dayHeading(d.day)}>
                    {d.items.map((n) => (
                      <Row key={n.id} n={n} onOpen={open} onRead={() => mark.mutate([n.id])} />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {list.hasNextPage ? (
            <div className="flex justify-center">
              <Button onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
                Load older
              </Button>
            </div>
          ) : null}
        </div>

        <aside className="space-y-5">
          <Panel title="Needs you now">
            {attention.length === 0 ? (
              <p className="text-sm text-[#6b6158]">Nothing urgent right now.</p>
            ) : (
              <ul aria-label="Needs you now" className="space-y-2">
                {attention.slice(0, 5).map((n) => (
                  <li key={n.id}>
                    <button type="button" onClick={() => open(n)} className="flex w-full items-center gap-3 rounded-2xl bg-cream px-3 py-2.5 text-left hover:bg-[#f6efe4]">
                      <span aria-hidden="true" className={`w-1 self-stretch rounded ${n.severity === "CRITICAL" ? "bg-brand-600" : "bg-[#e0b25c]"}`} />
                      <span className="min-w-0 flex-1">
                        <strong className="block text-sm font-semibold text-charcoal">{n.title}</strong>
                        <span className="text-xs text-[#6b6158]">
                          {dayHeading(localDay(n.createdAt)).split(" · ")[0]}, {timeText(n.createdAt)}
                        </span>
                      </span>
                      <span aria-hidden="true" className="text-brand-700">
                        →
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel tone="cream" title="What you're told about">
            <ul className="space-y-2 text-[0.8125rem] text-[#5b524a]">
              {(kitchen
                ? [
                    ["bg-brand-600", "Shortages reported in the kitchen"],
                    ["bg-[#c08a2e]", "Menus published or withdrawn"],
                    ["bg-[#9a8f84]", "Closures and weekly offs"],
                  ]
                : [
                    ["bg-[#3f6b3a]", "Payments, refunds and closed billing months"],
                    ["bg-brand-600", "Shortages reported by the kitchen"],
                    ["bg-[#c08a2e]", "Low stock and items close to expiry"],
                    ["bg-[#3b4a7a]", "WhatsApp messages that failed"],
                    ["bg-[#9a8f84]", "New students, menus and closures"],
                  ]
              ).map(([dot, text]) => (
                <li key={text} className="flex gap-2.5">
                  <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${dot}`} />
                  {text}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-[#6b6158]">Important ones also pop up while you work. You can't turn kinds off yet.</p>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

/** One notification: a coloured icon, title and tag, the text, a link to its page and "Mark as read". */
function Row({ n, onOpen, onRead }: { n: NotificationView; onOpen: (n: NotificationView) => void; onRead: () => void }) {
  const k = kindOf(n);
  const look = k ? KINDS[k] : { text: "text-[#5b524a]", tile: "bg-[#f3ece2]", icon: BellIcon };
  const I = urgent(n) ? AlertIcon : n.severity === "SUCCESS" ? CheckIcon : look.icon;
  const tag = n.severity === "CRITICAL" || n.severity === "WARNING" ? SEVERITY_TAG[n.severity] : null;
  const openText = OPEN_TEXT[n.kind] ?? "Open";
  return (
    <li className={`flex items-start gap-3.5 border-b border-[#f3ece2] px-[1.375rem] py-4 last:border-b-0 ${n.read ? "" : "bg-[#fffcf8] shadow-[inset_3px_0_0_#c74732]"}`}>
      <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-[0.8rem] ${look.tile} ${look.text}`}>
        <I className="size-[1.125rem]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className={`text-[0.9375rem] ${n.read ? "font-medium text-[#5b524a]" : "font-bold text-charcoal"}`}>{n.title}</span>
          {tag ? <span className={`rounded-full px-2 py-0.5 text-[0.6875rem] font-bold ${tag.tone}`}>{tag.label}</span> : null}
        </p>
        {n.body ? <p className="mt-0.5 text-sm text-[#5b524a]">{n.body}</p> : null}
        {n.link || !n.read ? (
          <p className="mt-2 flex flex-wrap gap-3.5 text-[0.8125rem]">
            {n.link ? (
              <button type="button" aria-label={`${openText}: ${n.title}`} onClick={() => onOpen(n)} className="font-semibold text-brand-700 hover:underline">
                {openText} →
              </button>
            ) : null}
            {n.read ? null : (
              <button type="button" aria-label={`Mark as read: ${n.title}`} onClick={onRead} className="font-semibold text-[#5b524a] hover:text-charcoal">
                Mark as read
              </button>
            )}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <time dateTime={n.createdAt} className="text-xs whitespace-nowrap text-[#6b6158]">
          {timeText(n.createdAt)}
        </time>
        {n.read ? null : <span role="img" aria-label="Unread" className="size-2.5 rounded-full bg-brand-600" />}
      </div>
    </li>
  );
}
