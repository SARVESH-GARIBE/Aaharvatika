import { useQuery } from "@tanstack/react-query";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { Body, Card } from "../ui/components";
import { listKitchenMealRequests } from "./meal-requests.api";

/** Approved meal changes to cook for, today and tomorrow. Nothing is shown when there are none. */
export function KitchenMealChanges() {
  const list = useQuery({ queryKey: ["kitchen", "meal-requests"], queryFn: ({ signal }) => listKitchenMealRequests(signal), refetchInterval: 60_000 });
  if (list.isError && !list.data) return <Body tone="error">{`Meal changes could not be loaded: ${describeError(list.error).message}`}</Body>;
  if (!list.data?.items?.length) return null;
  return (
    <Card title="Approved meal changes">
      {list.data.items.map((r) => (
        <Body key={r.id}>{`${r.request}\n${r.studentName} · ${r.mealName} · ${r.date === list.data.today ? "Today" : formatDay(r.date)}`}</Body>
      ))}
    </Card>
  );
}
