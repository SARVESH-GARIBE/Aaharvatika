import { PERMISSIONS } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { inputClass, labelClass } from "../../components/ui/styles";
import { listNotificationMeals } from "../../features/announcements/announcements.api";
import { can } from "../../features/auth/permissions";
import { formatDay } from "../../features/billing/ui";
import { addMealAlternative, decideMealRequest, listMealRequests, retireMealAlternative } from "../../features/meal-requests/meal-requests.api";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const STATUS = {
  PENDING_APPROVAL: { label: "Waiting for you", tone: "warning" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Not approved", tone: "neutral" },
} as const;

export function MealRequestsPage() {
  const { membership } = useMess();
  const { messId, role } = membership;
  const allowed = can(role, PERMISSIONS.BILLING_MANAGE);
  const queryClient = useQueryClient();
  const key = ["mess", messId, "meal-requests"] as const;
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => listMealRequests(messId, signal), enabled: allowed });
  const meals = useQuery({ queryKey: ["mess", messId, "meal-types"], queryFn: ({ signal }) => listNotificationMeals(messId, signal), enabled: allowed });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [mealTypeId, setMealTypeId] = useState("");
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const refresh = () => void queryClient.invalidateQueries({ queryKey: key });

  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => decideMealRequest(messId, id, { approve, note: notes[id]?.trim() || null }),
    onSettled: refresh,
  });
  const add = useMutation({
    mutationFn: () => addMealAlternative(messId, { mealTypeId, name: name.trim(), dailyLimit: limit ? Number(limit) : null }),
    onSuccess: () => {
      setName("");
      setLimit("");
    },
    onSettled: refresh,
  });
  const retire = useMutation({ mutationFn: (id: string) => retireMealAlternative(messId, id), onSettled: refresh });

  if (!allowed) return <Alert tone="error">You do not have access to this page.</Alert>;
  const failed = list.error ?? decide.error ?? add.error ?? retire.error;

  return (
    <div className="space-y-6">
      <PageHeader title="Meal requests" description="Changes students ask for on WhatsApp or their own page. Approving does not charge anything; extra items they add are charged at your price." />
      {failed ? <Alert tone="error">{describeError(failed).message}</Alert> : null}

      <section aria-label="Student requests" className="space-y-3">
        {list.data && list.data.requests.length === 0 ? <p className="text-sm text-slate-600">No student has asked for a change.</p> : null}
        <ul className="space-y-3">
          {list.data?.requests.map((r) => (
            <li key={r.id} aria-label={`${r.studentName}: ${r.request ?? ""}`} className="rounded-xl border border-line bg-white p-4 shadow-card">
              <div className="flex flex-wrap items-center gap-2">
                <p className="flex-1 font-medium text-charcoal">{`${r.studentName}: ${r.request ?? ""}`}</p>
                {r.kind === "ADD_ON" ? <Badge tone="neutral">Extra item</Badge> : null}
                {r.kind === "ALTERNATIVE" ? <Badge tone="neutral">Pre-approved option</Badge> : null}
                <Badge tone={STATUS[r.status as keyof typeof STATUS].tone}>{STATUS[r.status as keyof typeof STATUS].label}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-600">{`${r.mealName} · ${formatDay(r.date)}${r.note ? ` · ${r.note}` : ""}`}</p>
              {r.status === "PENDING_APPROVAL" ? (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className={`${labelClass} flex-1`}>
                    Note to the student (optional)
                    <input className={inputClass} maxLength={200} value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                  </label>
                  <Button variant="primary" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true })}>
                    Approve
                  </Button>
                  <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: false })}>
                    Reject
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Pre-approved options" className="space-y-3 rounded-xl border border-line bg-white p-4 shadow-card">
        <h2 className="text-lg font-semibold text-charcoal">Pre-approved options</h2>
        <p className="text-sm text-slate-600">A student who asks for one of these by name is accepted without asking you.</p>
        <ul className="space-y-2">
          {list.data?.alternatives.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 text-sm text-charcoal">
              <span className="flex-1">{`${a.mealName}: ${a.name}${a.dailyLimit ? ` (at most ${a.dailyLimit} a day)` : ""}`}</span>
              <Button disabled={retire.isPending} onClick={() => retire.mutate(a.id)}>
                Stop offering
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="grid items-end gap-3 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <label className={labelClass}>
            Meal
            <select className={inputClass} value={mealTypeId} onChange={(e) => setMealTypeId(e.target.value)}>
              <option value="">Choose a meal</option>
              {meals.data?.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className={labelClass}>
            Option
            <input className={inputClass} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className={labelClass}>
            Daily limit (optional)
            <input className={inputClass} type="number" min={1} max={1000} value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <Button type="submit" variant="primary" loading={add.isPending} disabled={!mealTypeId || name.trim().length < 2}>
            Add option
          </Button>
        </form>
      </section>
    </div>
  );
}
