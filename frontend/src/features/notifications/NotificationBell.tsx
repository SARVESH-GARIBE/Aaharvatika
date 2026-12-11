import type { NotificationView } from "@aaharvatika/shared";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { BellIcon } from "../../components/ui/icons";
import { useToast } from "../../components/ui/Toast";
import { NotificationItem } from "./NotificationItem";
import { itemsOf, unreadOf, useMarkNotificationsRead, useNotifications, useNotificationStream } from "./notifications.queries";

const SHOWN = 8;
export const badgeText = (n: number) => (n > 99 ? "99+" : String(n));

/** Opening a notification marks it read and goes to its page. Shared by the bell and the centre page. */
export function useOpenNotification(messId: string, after?: () => void) {
  const navigate = useNavigate();
  const mark = useMarkNotificationsRead(messId);
  return useCallback(
    (n: NotificationView) => {
      if (!n.read) mark.mutate([n.id]);
      after?.();
      if (n.link) void navigate(n.link);
    },
    [mark, navigate, after],
  );
}

/**
 * The top-bar bell: unread count, a short list of the newest, "Mark all as read" and a link to the full centre.
 * Also keeps the live stream open and pops a toast for important notifications as they arrive.
 */
// Memoised: the layout re-renders when the session changes (e.g. signing out empties the cache); the bell must not
// re-create its query then.
export const NotificationBell = memo(function NotificationBell({ messId, centreHref }: { messId: string; centreHref: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const list = useNotifications(messId);
  const mark = useMarkNotificationsRead(messId);
  const toast = useToast();
  const close = useCallback(() => setOpen(false), []);
  const openOne = useOpenNotification(messId, close);
  const unread = unreadOf(list.data);
  const items = itemsOf(list.data).slice(0, SHOWN);

  useNotificationStream(messId, (n) => {
    const tone = n.severity === "SUCCESS" ? "success" : n.severity === "CRITICAL" ? "error" : "notice";
    toast.show(tone, n.body ? `${n.title}: ${n.body}` : n.title, n.link ? { action: { label: "Open", onSelect: () => openOne(n) } } : undefined);
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className="relative grid size-10 place-items-center rounded-full text-slate-600 transition-colors hover:bg-charcoal/5 hover:text-charcoal"
      >
        <BellIcon />
        {unread > 0 ? (
          <span aria-hidden="true" className="absolute right-0.5 top-0.5 grid h-[1.15rem] min-w-[1.15rem] place-items-center rounded-full bg-brand-600 px-1 text-[0.65rem] font-semibold leading-none text-white ring-2 ring-white">
            {badgeText(unread)}
          </span>
        ) : null}
      </button>
      {open ? (
        <div role="dialog" aria-label="Notifications" className="absolute right-0 top-12 z-30 flex max-h-[calc(100dvh-5rem)] w-[min(22rem,calc(100vw-1.5rem))] origin-top-right animate-dialog-in flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-raised">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <p className="text-sm font-semibold text-charcoal">Notifications</p>
            <button
              type="button"
              disabled={unread === 0 || mark.isPending}
              onClick={() => mark.mutate("all")}
              className="text-xs font-medium text-brand-700 hover:underline disabled:text-slate-400 disabled:no-underline"
            >
              Mark all as read
            </button>
          </div>
          <div className="max-h-[min(26rem,70vh)] min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {list.isPending ? (
              <p className="px-4 py-6 text-sm text-slate-600">Loading…</p>
            ) : list.isError ? (
              <p role="alert" className="px-4 py-6 text-sm text-red-700">
                Could not load notifications.
              </p>
            ) : items.length === 0 ? (
              <div role="status" className="px-4 py-6 text-sm">
                <p className="font-semibold text-charcoal">No notifications yet</p>
                <p className="mt-1 text-slate-600">Payments, menus, closures and alerts will appear here.</p>
              </div>
            ) : (
              items.map((n) => <NotificationItem key={n.id} n={n} onOpen={openOne} />)
            )}
          </div>
          <Link to={centreHref} onClick={close} className="block shrink-0 border-t border-line px-4 py-2.5 text-center text-sm font-medium text-brand-700 transition-colors hover:bg-canvas">
            View all
          </Link>
        </div>
      ) : null}
    </div>
  );
});
