import type { NotificationView } from "@aaharvatika/shared";
import { AlertIcon, BellIcon, CheckIcon, WarningIcon } from "../../components/ui/icons";
import { notificationTime } from "./notification-time";

const SEVERITY = {
  CRITICAL: { icon: AlertIcon, chip: "bg-red-50 text-red-700", label: "Needs attention" },
  WARNING: { icon: WarningIcon, chip: "bg-warning-50 text-warning-800", label: "Warning" },
  SUCCESS: { icon: CheckIcon, chip: "bg-success-50 text-success-700", label: "Done" },
  INFO: { icon: BellIcon, chip: "bg-charcoal/5 text-slate-600", label: "Update" },
} as const;

/** One row: severity chip (icon + text for screen readers), title, body, time, and an unread dot. */
export function NotificationItem({ n, onOpen }: { n: NotificationView; onOpen: (n: NotificationView) => void }) {
  const s = SEVERITY[n.severity];
  const Icon = s.icon;
  return (
    <button
      type="button"
      onClick={() => onOpen(n)}
      className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-charcoal/[0.04] focus-visible:bg-charcoal/[0.04] ${n.read ? "" : "bg-brand-50/60"}`}
    >
      <span className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-full ${s.chip}`}>
        <Icon className="size-4" aria-hidden="true" />
        <span className="sr-only">{s.label}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm ${n.read ? "font-medium text-slate-700" : "font-semibold text-charcoal"}`}>{n.title}</span>
        {n.body ? <span className="mt-0.5 block text-sm text-slate-600">{n.body}</span> : null}
        <span className="mt-1 block text-xs text-slate-500">
          <time dateTime={n.createdAt}>{notificationTime(n.createdAt)}</time>
        </span>
      </span>
      {n.read ? null : (
        <span className="mt-2 size-2.5 shrink-0 rounded-full bg-brand-600" aria-label="Unread" role="img" />
      )}
    </button>
  );
}
