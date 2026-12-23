import type { ShortageReportStatus, ShortageReportView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { linkClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { formatDay } from "../billing/ui";
import { listShortageReports, updateShortageReport } from "./announcements.api";

const STATUS: Record<ShortageReportStatus, { label: string; tone: BadgeTone }> = {
  OPEN: { label: "New", tone: "warning" },
  ACKNOWLEDGED: { label: "Acknowledged", tone: "neutral" },
  RESOLVED: { label: "Resolved", tone: "success" },
  REJECTED: { label: "Rejected", tone: "danger" },
};

function describe(r: ShortageReportView): string {
  const amount = r.quantity === null ? "" : ` · ${r.quantityKind === "REMAINING" ? "left" : "need"} ${r.quantity}${r.unit ? ` ${r.unit}` : ""}`;
  return `${r.item}${amount}`;
}

/** The notification page, filled in for a prepared-food shortage. Nothing is sent from here. */
function notifyLink(messId: string, r: ShortageReportView): string {
  const q = new URLSearchParams({ kind: "FOOD_SHORTAGE", date: r.date, meal: r.mealTypeId ?? "", report: r.id, message: `${r.item} has run short.` });
  return `/m/${encodeURIComponent(messId)}/announcements?${q.toString()}`;
}

/** What the kitchen reported on WhatsApp: ingredients and prepared food, kept apart. */
export function ShortageReports({ messId }: { messId: string }) {
  const qc = useQueryClient();
  const key = ["mess", messId, "shortage-reports"] as const;
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => listShortageReports(messId, signal), refetchInterval: 30_000 });
  const update = useMutation({
    mutationFn: (v: { id: string; status: "ACKNOWLEDGED" | "RESOLVED" | "REJECTED" }) => updateShortageReport(messId, v.id, { status: v.status }),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  return (
    <section aria-label="Kitchen reports" className="space-y-3">
      <h2 className="text-lg font-semibold text-charcoal">Kitchen reports</h2>
      {update.error ? <Alert tone="error">{describeError(update.error).message}</Alert> : null}
      {list.isError ? <Alert tone="error">{describeError(list.error).message}</Alert> : null}
      {list.data && list.data.items.length === 0 ? <p className="text-sm text-slate-600">The kitchen has not reported anything.</p> : null}
      <ul className="space-y-3">
        {list.data?.items.map((r) => (
          <li key={r.id} aria-label={describe(r)} className="rounded-xl border border-line bg-white p-4 shadow-card">
            <div className="flex flex-wrap items-center gap-2">
              <p className="flex-1 font-medium text-charcoal">{describe(r)}</p>
              <Badge tone="neutral">{r.kind === "FOOD" ? "Prepared food" : "Ingredient"}</Badge>
              {r.urgency === "URGENT" ? <Badge tone="danger">Urgent</Badge> : null}
              <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              {`${formatDay(r.date)}${r.mealName ? ` · ${r.mealName}` : ""} · reported by ${r.reportedByName}${r.handledByName ? ` · ${STATUS[r.status].label.toLowerCase()} by ${r.handledByName}` : ""}`}
            </p>
            {r.note ? <p className="mt-1 text-sm text-slate-600">{r.note}</p> : null}
            {r.inventory ? (
              <p className="mt-1 text-sm text-slate-600">
                {`Stock on record: ${r.inventory.balance} ${r.inventory.unit.toLowerCase()} · `}
                <Link to={`/m/${encodeURIComponent(messId)}/inventory/${r.inventory.itemId}`} className={linkClass}>
                  Open in inventory
                </Link>
              </p>
            ) : null}
            {r.status === "OPEN" || r.status === "ACKNOWLEDGED" ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {r.status === "OPEN" ? <Button onClick={() => update.mutate({ id: r.id, status: "ACKNOWLEDGED" })}>Acknowledge</Button> : null}
                <Button variant="primary" onClick={() => update.mutate({ id: r.id, status: "RESOLVED" })}>
                  Resolved
                </Button>
                <Button onClick={() => update.mutate({ id: r.id, status: "REJECTED" })}>Reject</Button>
                {r.kind === "FOOD" ? (
                  <Link to={notifyLink(messId, r)} className={`${linkClass} self-center text-sm`}>
                    Write a student notification
                  </Link>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
