import type { DineInMeal, ScanOutcome } from "@aaharvatika/shared";
import { useLocation } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useDineInHistory, useDineInToday, useOwnAttendance } from "../../features/dine-in/dine-in.queries";
import { ScanResult } from "../../features/dine-in/ScanResult";
import { clockTime, MEAL_STATUS } from "../../features/dine-in/meal-status";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { describeError } from "../../lib/errors";

/** The student's own day: today's three meals, what they collected this month and their attendance. */
export function StudentDashboard({ messId, name, messName }: { messId: string; name: string; messName: string }) {
  const today = useDineInToday(messId);
  // Set only by the Kitchen QR page right after a scan; the server's answer, shown once.
  const scan = (useLocation().state as { scan?: ScanOutcome } | null)?.scan;
  return (
    <div className="space-y-5">
      {scan ? <ScanResult scan={scan} /> : null}
      <section aria-label="Today" className="rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card">
        <p className="text-sm text-stone-600">Namaste{name ? `, ${name}` : ""}!</p>
        <h1 className="mt-1 text-xl font-semibold">Welcome to {messName}</h1>
        {today.data ? <p className="text-sm text-stone-600">{formatMenuDate(today.data.date, "long")}</p> : null}
        {today.isPending ? (
          <div className="mt-4"><ListSkeleton label="Loading today's meals" rows={3} /></div>
        ) : today.isError ? (
          <div className="mt-4 space-y-3">
            <Alert tone="error">{describeError(today.error).message}</Alert>
            <Button onClick={() => void today.refetch()}>Try again</Button>
          </div>
        ) : (
          <ul className="mt-4 space-y-3" aria-label="Today's meals">
            {today.data.meals.map((m) => (
              <MealRow key={m.mealTypeId} meal={m} timeZone={today.data.timeZone} />
            ))}
          </ul>
        )}
      </section>
      <History messId={messId} />
      <Attendance messId={messId} />
    </div>
  );
}

function MealRow({ meal, timeZone }: { meal: DineInMeal; timeZone: string }) {
  const s = MEAL_STATUS[meal.status];
  const detail =
    meal.status === "COLLECTED" ? `at ${clockTime(meal.collectedAt, timeZone)}` : meal.startsAt && meal.endsAt && (meal.status === "AVAILABLE" || meal.status === "UPCOMING") ? `${clockTime(meal.startsAt, timeZone)} – ${clockTime(meal.endsAt, timeZone)}` : "";
  return (
    <li className={`rounded-xl border p-4 ${meal.status === "AVAILABLE" ? "border-brand-600 bg-[#fdf1ec]" : "border-[#efe6da] bg-cream"}`}>
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold">{meal.mealName}</span>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      <p className="mt-1 text-sm text-stone-600">{s.hint}{detail ? ` ${detail}` : ""}</p>
    </li>
  );
}

function History({ messId }: { messId: string }) {
  const history = useDineInHistory(messId);
  return (
    <section aria-label="Meals this month" className="rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card">
      <h2 className="text-lg font-semibold">Meals this month</h2>
      {history.isPending ? (
        <div className="mt-3"><ListSkeleton label="Loading your meals" rows={2} /></div>
      ) : history.isError ? (
        <Alert tone="error" className="mt-3">{describeError(history.error).message}</Alert>
      ) : history.data.collections.length === 0 ? (
        <p className="mt-2 text-sm text-stone-600">No meals collected yet this month.</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-stone-600">{history.data.collections.length} collected</p>
          <ul className="mt-3 divide-y divide-[#efe6da]">
            {[...history.data.collections].reverse().map((c) => (
              <li key={`${c.date}-${c.mealTypeId}`} className="flex justify-between gap-3 py-2 text-sm">
                <span>{formatMenuDate(c.date, "short")}</span>
                <span className="font-medium">{c.mealName}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Attendance({ messId }: { messId: string }) {
  const attendance = useOwnAttendance(messId);
  return (
    <section aria-label="Attendance" className="rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card">
      <h2 className="text-lg font-semibold">Attendance</h2>
      {attendance.isPending ? (
        <div className="mt-3"><ListSkeleton label="Loading attendance" rows={1} /></div>
      ) : attendance.isError ? (
        <Alert tone="error" className="mt-3">{describeError(attendance.error).message}</Alert>
      ) : (
        <div className="mt-2">
          <p className="text-sm text-stone-600">
            Present {attendance.data.present} · Absent {attendance.data.absent} · Leave {attendance.data.leave}
          </p>
          <div className="mt-3 flex flex-wrap gap-1" aria-label="Days of the month">
            {attendance.data.days.split("").map((c, i) => (
              <span key={i} title={`Day ${i + 1}`} className={`inline-flex size-7 items-center justify-center rounded text-xs font-medium ${c === "P" ? "bg-green-100 text-green-800" : c === "A" ? "bg-red-100 text-red-800" : c === "L" ? "bg-amber-100 text-amber-800" : "bg-stone-100 text-stone-400"}`}>
                {i + 1}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
