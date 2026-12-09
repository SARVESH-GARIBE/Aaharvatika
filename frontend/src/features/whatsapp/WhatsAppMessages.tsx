import type { WhatsAppMessageView } from "@aaharvatika/shared";
import { Badge } from "../../components/ui/Badge";
import { formatDate, formatDateTime } from "../../lib/format";
import { KIND, reasonText, STATUS } from "./labels";

/** One line per message: what, for which meal, its delivery state and why it failed or was not sent. Never a number or a pass. */
export function WhatsAppMessageList({ messages, label, showStudent = false }: { messages: WhatsAppMessageView[]; label: string; showStudent?: boolean }) {
  if (messages.length === 0) return <p className="text-sm text-slate-600">No WhatsApp messages yet.</p>;
  return (
    <ul aria-label={label} className="divide-y divide-line">
      {messages.map((m) => {
        const status = STATUS[m.status];
        const why = reasonText(m.status === "FAILED" ? m.lastError : m.status === "CANCELLED" || m.kind === "PASS_UNAVAILABLE" ? m.detail : null);
        const when = m.readAt ?? m.deliveredAt ?? m.sentAt ?? m.failedAt ?? m.cancelledAt ?? m.createdAt;
        return (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            {showStudent ? <span className="font-medium text-charcoal">{m.studentName}</span> : null}
            <span>
              {KIND[m.kind]}
              {m.mealName && m.date ? ` · ${m.mealName}, ${formatDate(m.date)}` : ""}
            </span>
            <Badge tone={status.tone}>{status.label}</Badge>
            <span className="text-slate-600">{formatDateTime(when)}</span>
            {why ? <span className="w-full text-slate-600">{m.status === "FAILED" ? `Failed: ${why}.` : m.kind === "PASS_UNAVAILABLE" ? `Reason: ${why}.` : `Not sent: ${why}.`}</span> : null}
            {m.status === "QUEUED" && m.attempts > 0 ? <span className="w-full text-slate-600">{`Retrying (${m.attempts} attempt${m.attempts === 1 ? "" : "s"} so far).`}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
