import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { TodayMealsGrid } from "../../features/today/TodayMeals";
import { KitchenShortages } from "../../features/shortages/KitchenShortages";
import { useKitchenToday } from "../../features/today/today.queries";
import { describeError } from "../../lib/errors";

/**
 * The kitchen's Today: what to prepare and how collection is going, from the SAME server read as the messwala's
 * dashboard — counts, portion changes, menus and closures only (no names, phone numbers or billing).
 */
export function KitchenTodayPage() {
  const today = useKitchenToday();
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="text-sm text-slate-600">{today.data ? `${formatMenuDate(today.data.date)} · updates every minute` : "What to prepare and serve today."}</p>
      </div>
      {today.isPending ? (
        <ListSkeleton label="Loading today…" rows={3} />
      ) : today.isError ? (
        <>
          <Alert tone="error">{describeError(today.error).message}</Alert>
          <Button onClick={() => void today.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          <TodayMealsGrid data={today.data} kitchen />
          <KitchenShortages meals={today.data.meals} />
        </>
      )}
    </div>
  );
}
