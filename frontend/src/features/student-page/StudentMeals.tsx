import type { StudentDeliveryResponse, StudentMealState, StudentMealView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { describeError } from "../../lib/errors";
import { formatPaise } from "../billing/money";
import { CustomizeDialog } from "./CustomizeDialog";
import { FeedbackDialog } from "./FeedbackDialog";
import { cancelMealChange, confirmTiffin, getStudentBill, getStudentDelivery, getStudentMeals } from "./student-page.api";
import { studentError } from "./student-error";

const card = "rounded-2xl border border-[#efe6da] bg-white p-5 shadow-card";

const STATE: Partial<Record<StudentMealState, { label: string; tone: BadgeTone }>> = {
  NOT_ON_PLAN: { label: "Not on your plan", tone: "neutral" },
  SKIPPED: { label: "Skipped", tone: "warning" },
  COLLECTED: { label: "Collected", tone: "success" },
  DELIVERED: { label: "Delivered", tone: "success" },
  CLOSED: { label: "Mess closed", tone: "warning" },
  OVER: { label: "Over", tone: "neutral" },
};
const CHANGE: Record<string, { label: string; tone: BadgeTone }> = {
  APPROVED: { label: "Accepted", tone: "success" },
  PENDING_APPROVAL: { label: "Waiting for your mess", tone: "warning" },
  REJECTED: { label: "Not accepted", tone: "danger" },
};

const time = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone, hour: "numeric", minute: "2-digit" });
const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });

/** The signed-in student's day: their tiffin, today's and tomorrow's meals with Customize and Feedback, and their bill. */
export function StudentMeals({ messId }: { messId: string }) {
  const client = useQueryClient();
  const key = ["student", messId] as const;
  const meals = useQuery({ queryKey: [...key, "meals"], queryFn: ({ signal }) => getStudentMeals(messId, signal), refetchInterval: 60_000 });
  const delivery = useQuery({ queryKey: [...key, "delivery"], queryFn: ({ signal }) => getStudentDelivery(messId, signal), refetchInterval: 60_000 });
  const bill = useQuery({ queryKey: [...key, "bill"], queryFn: ({ signal }) => getStudentBill(messId, signal) });
  const [open, setOpen] = useState<{ what: "customize" | "feedback"; meal: StudentMealView } | null>(null);
  const refresh = () => void client.invalidateQueries({ queryKey: key });
  const cancel = useMutation({ mutationFn: (id: string) => cancelMealChange(messId, id), onSettled: refresh });
  const received = useMutation({ mutationFn: (stopId: string) => confirmTiffin(messId, stopId), onSettled: refresh });

  if (meals.isPending) return <ListSkeleton label="Loading your meals" rows={3} />;
  if (meals.isError) {
    return (
      <div>
        <Alert tone="error" title="Your meals could not be loaded">{describeError(meals.error).message}</Alert>
        <Button className="mt-3" onClick={() => void meals.refetch()}>Try again</Button>
      </div>
    );
  }
  const { timeZone, businessDate } = meals.data;
  const groups = [
    { title: "Today", list: meals.data.meals.filter((m) => m.date === businessDate), empty: "No menu is published for today yet." },
    { title: "Tomorrow", list: meals.data.meals.filter((m) => m.date > businessDate), empty: "Tomorrow's menu is not published yet." },
    { title: "Yesterday: how was it?", list: meals.data.meals.filter((m) => m.date < businessDate), empty: null },
  ];

  return (
    <div className="space-y-6">
      <Tiffin delivery={delivery.data?.delivery ?? null} timeZone={timeZone} pending={received.isPending} error={received.error} onReceived={(id) => received.mutate(id)} />
      {cancel.error ? <Alert tone="error">{studentError(cancel.error)}</Alert> : null}
      {groups.map((g) =>
        g.list.length === 0 && g.empty === null ? null : (
          <section key={g.title} aria-label={g.title} className="space-y-3">
            <h2 className="text-lg font-semibold">{g.title}</h2>
            {g.list.length === 0 ? <p className="text-sm text-stone-600">{g.empty}</p> : null}
            {g.list.map((m) => (
              <MealCard key={`${m.date}:${m.mealTypeId}`} meal={m} timeZone={timeZone} cancelling={cancel.isPending ? cancel.variables : null} onCancel={(id) => cancel.mutate(id)} onOpen={(what) => setOpen({ what, meal: m })} />
            ))}
          </section>
        ),
      )}
      {bill.data ? (
        <section aria-label="Your bill" className={card}>
          <p className="text-sm text-stone-600">To pay</p>
          <p className="text-2xl font-semibold tabular-nums">{formatPaise(Math.max(0, bill.data.duePaise))}</p>
          <p className="mt-1 text-sm text-stone-600">Extra items you add to a meal are charged when your mess closes the month.</p>
          {bill.data.payment ? <a className="mt-3 inline-block font-medium text-brand-700 underline-offset-4 hover:underline" href={bill.data.payment.uri}>Pay with a UPI app</a> : null}
        </section>
      ) : null}
      {open?.what === "customize" ? <CustomizeDialog messId={messId} meal={open.meal} when={dayName(open.meal.date)} until={open.meal.changeUntil && open.meal.canChange ? time(open.meal.changeUntil, timeZone) : null} onDone={refresh} onClose={() => setOpen(null)} /> : null}
      {open?.what === "feedback" ? <FeedbackDialog messId={messId} meal={open.meal} onDone={refresh} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function MealCard({ meal, timeZone, cancelling, onCancel, onOpen }: { meal: StudentMealView; timeZone: string; cancelling: string | null; onCancel: (id: string) => void; onOpen: (what: "customize" | "feedback") => void }) {
  const state = STATE[meal.state];
  return (
    <article aria-label={`${meal.name}, ${dayName(meal.date)}`} className={card}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">{meal.name}</h3>
          <p className="text-sm text-stone-600">{time(meal.startsAt, timeZone)} to {time(meal.endsAt, timeZone)}</p>
        </div>
        {state ? <Badge tone={state.tone}>{state.label}</Badge> : null}
      </div>
      <p className="mt-3">{meal.dishes.map((d) => d.name).join(", ")}</p>
      {meal.note ? <p className="mt-1 text-sm text-stone-600">{meal.note}</p> : null}

      {meal.changes.length > 0 ? (
        <ul aria-label="Your changes" className="mt-4 space-y-2 border-t border-[#efe6da] pt-3">
          {meal.changes.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1">
                {c.label}
                {c.pricePaise !== null ? <span className="text-stone-600"> · {formatPaise(c.pricePaise)}</span> : null}
                {c.note ? <span className="block text-stone-600">Your mess: {c.note}</span> : null}
              </span>
              <Badge tone={CHANGE[c.status]?.tone ?? "neutral"}>{CHANGE[c.status]?.label ?? c.status}</Badge>
              {c.canCancel ? <Button size="sm" aria-label={`Cancel ${c.label}`} loading={cancelling === c.id} disabled={cancelling !== null} onClick={() => onCancel(c.id)}>Cancel</Button> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {meal.feedback ? <p className="mt-4 text-sm text-stone-600">You gave {meal.feedback.rating} of 5{meal.feedback.comment ? `: ${meal.feedback.comment}` : ""}</p> : null}
      {meal.canAsk || meal.canRate ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {meal.canAsk ? <Button variant="primary" onClick={() => onOpen("customize")}>Customize</Button> : null}
          {meal.canRate ? <Button onClick={() => onOpen("feedback")}>{meal.feedback ? "Change feedback" : "Give feedback"}</Button> : null}
        </div>
      ) : null}
      {meal.canChange && meal.changeUntil ? <p className="mt-2 text-sm text-stone-600">Change it until {new Date(meal.changeUntil).toLocaleDateString("en-IN", { timeZone, weekday: "long" })}, {time(meal.changeUntil, timeZone)}.</p> : null}
    </article>
  );
}

function Tiffin({ delivery, timeZone, pending, error, onReceived }: { delivery: StudentDeliveryResponse["delivery"]; timeZone: string; pending: boolean; error: unknown; onReceived: (stopId: string) => void }) {
  if (!delivery) return null;
  if (delivery.confirmedAt) return <Alert tone="success">You received your tiffin at {time(delivery.confirmedAt, timeZone)}.</Alert>;
  if (delivery.canConfirm) {
    return (
      <section aria-label="Your tiffin" className={`${card} border-brand-600`}>
        <h2 className="text-lg font-semibold">Your tiffin has arrived</h2>
        <p className="mt-1 text-sm text-stone-600">Did you get it?</p>
        {error ? <Alert tone="error" className="mt-3">{describeError(error).message}</Alert> : null}
        <Button variant="primary" className="mt-3" loading={pending} onClick={() => onReceived(delivery.stopId)}>Yes, received</Button>
      </section>
    );
  }
  if (delivery.status !== "ON_THE_WAY") return null;
  return <Alert tone="info">Your tiffin is on the way{delivery.eta ? `: about ${delivery.eta.minutes} minutes` : ""}.</Alert>;
}
