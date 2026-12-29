import { useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, hintClass, inputClass, labelClass } from "../../components/ui/styles";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useKitchenConfirm, useKitchenStudentSearch } from "./dine-in.queries";
import { MEAL_STATUS } from "./meal-status";

/**
 * Dine-in confirmation: the student shows nothing. The kitchen finds them by name, sees which of today's meals they
 * may have, and confirms the one they are eating. The server decides eligibility and refuses a second confirmation,
 * so a double tap, or two devices, still record one collection.
 */
export function DineInConfirmPanel() {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const search = useKitchenStudentSearch(q);
  const confirm = useKitchenConfirm();
  const [done, setDone] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    setDone(null);
    confirm.reset();
    setQ(typed.trim());
  }

  function record(memberId: string, mealTypeId: string, name: string, mealName: string) {
    if (confirm.isPending) return;
    setDone(null);
    setPendingKey(`${memberId}:${mealTypeId}`);
    confirm.mutate({ memberId, mealTypeId }, { onSuccess: () => setDone(`${name}: ${mealName} recorded.`), onSettled: () => setPendingKey(null) });
  }

  const refused = confirm.error instanceof ApiError ? confirm.error : null;

  return (
    <section className={`${cardClass} p-5`} aria-label="Confirm a student's meal">
      <h2 className="text-lg font-semibold">Confirm by name</h2>
      <p className="mt-1 text-sm text-slate-600">For students at the counter. Search their name and confirm the meal they are having.</p>
      <form onSubmit={submit} className="mt-3 flex gap-2" role="search">
        <div className="flex-1">
          <label htmlFor="dine-in-q" className={labelClass}>Student name</label>
          <input id="dine-in-q" value={typed} onChange={(e) => setTyped(e.target.value.slice(0, 60))} autoComplete="off" placeholder="Type at least 2 letters" className={inputClass} />
        </div>
        <Button type="submit" variant="primary" className="self-end" disabled={typed.trim().length < 2}>Search</Button>
      </form>
      <p className={hintClass}>Only students of this mess appear.</p>

      {done ? <Alert tone="success" className="mt-3">{done}</Alert> : null}
      {confirm.isError ? (
        <Alert tone={refused?.status === 409 ? "warning" : "error"} className="mt-3">
          {refused?.code === "ALREADY_COLLECTED" ? "This meal was already collected." : describeError(confirm.error).message}
        </Alert>
      ) : null}

      {q.length >= 2 ? (
        search.isPending ? (
          <div className="mt-3"><ListSkeleton label="Searching" rows={2} /></div>
        ) : search.isError ? (
          <Alert tone="error" className="mt-3">{describeError(search.error).message}</Alert>
        ) : search.data.students.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">No student found with that name.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {search.data.students.map((s) => (
              <li key={s.memberId} className="rounded-xl border border-line p-3">
                <p className="font-semibold">{s.name}</p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {s.meals.map((m) => {
                    const status = MEAL_STATUS[m.status];
                    const key = `${s.memberId}:${m.mealTypeId}`;
                    return (
                      <li key={m.mealTypeId} className="flex items-center gap-2 rounded-lg bg-cream px-3 py-2 text-sm">
                        <span className="font-medium">{m.mealName}</span>
                        {m.status === "AVAILABLE" ? (
                          <Button size="sm" variant="primary" loading={pendingKey === key} disabled={confirm.isPending} onClick={() => record(s.memberId, m.mealTypeId, s.name, m.mealName)}>
                            Confirm {m.mealName}
                          </Button>
                        ) : (
                          <Badge tone={status.tone}>{status.label}</Badge>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </section>
  );
}
