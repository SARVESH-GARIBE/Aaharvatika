import { useQuery } from "@tanstack/react-query";
import { describeError } from "../../lib/errors";
import { formatMenuDate } from "../menu-days/day-state";
import { listKitchenMealRequests } from "./meal-requests.api";

/** Approved meal changes to cook for, today and tomorrow. Nothing is shown when there are none. */
export function KitchenMealChanges() {
  const list = useQuery({ queryKey: ["kitchen", "meal-requests"], queryFn: ({ signal }) => listKitchenMealRequests(signal), refetchInterval: 60_000 });
  if (list.isError) return <p className="text-sm text-red-800">Meal changes could not be loaded: {describeError(list.error).message}</p>;
  if (!list.data || list.data.items.length === 0) return null;
  return (
    <section aria-labelledby="meal-changes-heading" className="rounded-xl border border-line bg-white p-4 shadow-card sm:p-5">
      <h2 id="meal-changes-heading" className="text-base font-semibold">
        Approved meal changes
      </h2>
      <ul className="mt-2 divide-y divide-line">
        {list.data.items.map((r) => (
          <li key={r.id} className="py-2 text-sm">
            <p className="font-medium break-words">{r.request}</p>
            <p className="text-slate-600">
              {r.studentName} · {r.mealName} · {r.date === list.data.today ? "Today" : formatMenuDate(r.date)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
