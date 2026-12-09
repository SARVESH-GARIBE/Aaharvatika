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
    <ol className="space-y-3 border-l-2 border-line pl-4">
      {history.map((entry, index) => (
        <li key={`${entry.at}-${index}`} className="text-sm">
          <p className="font-medium text-charcoal">{LABELS[entry.action]}</p>
          {entry.action === "renamed" && entry.newName ? (
            <p className="text-slate-700">
              “{entry.previousName ?? ""}” → “{entry.newName}”
            </p>
          ) : null}
          <p className="text-slate-600">
            {formatDateTime(entry.at)}
            {entry.by ? ` · by ${entry.by}` : ""}
          </p>
        </li>
      ))}
    </ol>
  );
}
