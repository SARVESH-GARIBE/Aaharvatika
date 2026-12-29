import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, linkClass } from "../../components/ui/styles";
import { useMe } from "../../features/auth/auth.hooks";
import { DineInConfirmPanel } from "../../features/dine-in/DineInConfirmPanel";
import { kitchenRefusal } from "../../features/kitchen/kitchen-refusals";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { useKitchenCollectionSummary } from "../../features/meals/meals.queries";
import { describeError } from "../../lib/errors";

/**
 * Meal collection for kitchen staff: find the student at the counter by name and confirm the meal they are having, with
 * the day's counts beside it. Students carry no pass or QR code (they scan the kitchen QR only to see their own meals);
 * the server decides eligibility and refuses a second confirmation.
 */
export function KitchenCollectPage() {
  const summary = useKitchenCollectionSummary();
  const isMesswala = (useMe().data?.memberships ?? []).some((m) => m.role === "MESSWALA");
  const refusal = summary.isError ? kitchenRefusal(summary.error) : null;

  if (refusal) {
    return (
      <div className="space-y-3">
        <Alert tone={refusal.code === "NOT_FOUND" ? "info" : "warning"} title={refusal.title}>
          {refusal.text}
        </Alert>
        {isMesswala ? (
          <Link to="/" className={linkClass}>
            Go to the Messwala Panel
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <DineInConfirmPanel />
      <SummaryPanel summary={summary} />
    </div>
  );
}

function SummaryPanel({ summary }: { summary: ReturnType<typeof useKitchenCollectionSummary> }) {
  return (
    <section aria-labelledby="summary-heading" className={`${cardClass} space-y-4 p-5`}>
      <div className="space-y-0.5">
        <h2 id="summary-heading" className="text-base font-semibold">
          Today's collections
        </h2>
        <p className="text-xs text-slate-600">{summary.data ? `${formatMenuDate(summary.data.date)} · updates every 30 seconds` : "Counts per published meal"}</p>
      </div>
      {summary.isPending ? (
        <ListSkeleton label="Loading today's counts…" rows={2} />
      ) : summary.isError ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load the counts">
            {describeError(summary.error).message} Scanning still works.
          </Alert>
          <Button size="sm" onClick={() => void summary.refetch()}>
            Try again
          </Button>
        </div>
      ) : summary.data.meals.length === 0 ? (
        <p className="rounded-xl bg-canvas px-4 py-5 text-center text-sm text-slate-600">No meals are published for today.</p>
      ) : (
        <>
          <ul aria-label="Collections per meal" className="divide-y divide-line rounded-xl border border-line">
            {summary.data.meals.map((m) => (
              <li
                key={m.mealTypeId}
                aria-label={`${m.name}: ${m.collected} collected${m.closed ? ", closed" : ""}`}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <span className="flex items-center gap-2 font-medium text-charcoal">
                  {m.name}
                  {m.closed ? <span className="rounded-full border border-warning-200 bg-warning-50 px-2 py-0.5 text-xs font-medium text-warning-900">Closed — no service</span> : null}
                </span>
                <span className="text-2xl font-semibold tabular-nums text-charcoal">{m.collected}</span>
              </li>
            ))}
          </ul>
          <p className="flex justify-between px-1 text-sm text-slate-600">
            <span>Total today</span>
            <span className="font-semibold tabular-nums text-charcoal">{summary.data.meals.reduce((n, m) => n + m.collected, 0)}</span>
          </p>
        </>
      )}
    </section>
  );
}
