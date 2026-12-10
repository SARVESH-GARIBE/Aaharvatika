import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { BellIcon } from "../../components/ui/icons";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { describeError } from "../../lib/errors";
import { useOpenNotification } from "./NotificationBell";
import { NotificationItem } from "./NotificationItem";
import { itemsOf, unreadOf, useMarkNotificationsRead, useNotifications } from "./notifications.queries";

/** The full history for one person in one mess: filter to unread, mark all read, load older. */
export function NotificationCentre({ messId, description }: { messId: string; description: string }) {
  const list = useNotifications(messId);
  const mark = useMarkNotificationsRead(messId);
  const open = useOpenNotification(messId);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const unread = unreadOf(list.data);
  const all = itemsOf(list.data);
  const items = unreadOnly ? all.filter((n) => !n.read) : all;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Notifications"
        description={description}
        actions={
          <Button size="sm" disabled={unread === 0} loading={mark.isPending} onClick={() => mark.mutate("all")}>
            Mark all as read
          </Button>
        }
      />
      <div role="group" aria-label="Show" className="inline-flex rounded-full border border-line bg-white p-1 text-sm">
        {[
          { v: false, label: "All" },
          { v: true, label: `Unread (${unread})` },
        ].map((o) => (
          <button
            key={o.label}
            type="button"
            aria-pressed={unreadOnly === o.v}
            onClick={() => setUnreadOnly(o.v)}
            className={`rounded-full px-3 py-1 font-medium transition-colors ${unreadOnly === o.v ? "bg-charcoal text-white" : "text-slate-700 hover:bg-charcoal/5"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      {mark.isError ? <Alert tone="error">{describeError(mark.error).message}</Alert> : null}
      {list.isPending ? (
        <ListSkeleton label="Loading notifications" />
      ) : list.isError ? (
        <Alert tone="error">{describeError(list.error).message}</Alert>
      ) : items.length === 0 ? (
        <EmptyState icon={<BellIcon />} title={unreadOnly ? "Nothing unread" : "No notifications yet"}>
          {unreadOnly ? "You're all caught up." : "Payments, menus, closures and alerts will appear here as they happen."}
        </EmptyState>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-white">
          <div className="divide-y divide-line">
            {items.map((n) => (
              <NotificationItem key={n.id} n={n} onOpen={open} />
            ))}
          </div>
        </div>
      )}
      {list.hasNextPage ? (
        <Button onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
          Load older
        </Button>
      ) : null}
    </div>
  );
}
