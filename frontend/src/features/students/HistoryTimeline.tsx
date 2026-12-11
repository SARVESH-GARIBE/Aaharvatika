import type { StudentHistoryAction, StudentHistoryEntry } from "@aaharvatika/shared";
import { formatDateTime } from "../../lib/format";

const LABELS: Record<StudentHistoryAction, string> = {
  enrolled: "Enrolled",
  deactivated: "Deactivated",
  reactivated: "Reactivated",
  marked_wrong_number: "Marked as a wrong number",
  renamed: "Name corrected",
};

export function HistoryTimeline({ history }: { history: StudentHistoryEntry[] }) {
  if (history.length === 0) return <p className="text-sm text-slate-600">No history yet.</p>;
  return (
    <ol className="divide-y divide-line">
      {history.map((entry, index) => (
        <li key={`${entry.at}-${index}`} className="flex flex-wrap items-baseline gap-x-2 py-1.5 text-sm">
          <span className="font-medium text-charcoal">{LABELS[entry.action]}</span>
          {entry.action === "renamed" && entry.newName ? <span className="text-slate-700">“{entry.previousName ?? ""}” → “{entry.newName}”</span> : null}
          <span className="ml-auto text-xs text-slate-600">
            {formatDateTime(entry.at)}
            {entry.by ? ` · by ${entry.by}` : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}
