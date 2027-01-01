import { STUDENT_PAGE, type CustomizeMealResult, type StudentMealView } from "@aaharvatika/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { hintClass, labelClass, textareaClass } from "../../components/ui/styles";
import { formatPaise } from "../billing/money";
import { studentError } from "./student-error";
import { customizeMeal } from "./student-page.api";

const OUTCOME = { ACCEPTED: "Done", WAITING: "Sent to your mess. You will get a WhatsApp message when they answer", REFUSED: "Not done" } as const;

/** Free swaps, priced extras, and a written request. The price is always shown before anything is added to the bill. */
export function CustomizeDialog({ messId, meal, when, until, onDone, onClose }: { messId: string; meal: StudentMealView; when: string; until: string | null; onDone: () => void; onClose: () => void }) {
  const [swap, setSwap] = useState("");
  const [count, setCount] = useState<Record<string, number>>({});
  const [request, setRequest] = useState("");
  const taken = new Set(meal.changes.filter((c) => c.status !== "REJECTED").map((c) => c.label.replace(/ × \d+$/, "")));
  const swapped = meal.changes.some((c) => c.kind === "ALTERNATIVE" && c.status === "APPROVED");
  const addOns = meal.addOns.filter((a) => !taken.has(a.name));
  const chosen = addOns.flatMap((a) => (count[a.itemId] ? [{ itemId: a.itemId, quantity: count[a.itemId]!, unitPricePaise: a.unitPricePaise }] : []));
  const total = chosen.reduce((sum, a) => sum + a.quantity * a.unitPricePaise, 0);
  const text = request.trim();
  const save = useMutation({
    mutationFn: () => customizeMeal(messId, { date: meal.date, mealTypeId: meal.mealTypeId, alternativeId: swap || null, addOns: chosen, request: text || null }),
    onSettled: onDone,
  });
  const ready = Boolean(swap) || chosen.length > 0 || text.length >= 3;

  return (
    <Modal title={`Customize ${meal.name}`} onClose={onClose} busy={save.isPending}>
      {save.data ? (
        <div className="space-y-4">
          <ul aria-label="What happened" className="space-y-2">
            {save.data.results.map((r, i) => (
              <li key={i}><Result result={r} /></li>
            ))}
          </ul>
          <Button variant="primary" className="w-full" onClick={onClose}>Close</Button>
        </div>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !save.isPending) save.mutate();
          }}
        >
          <p className="text-sm text-stone-600">{when}{until ? `. Swaps and extras until ${until}.` : ". It is too late for swaps and extras, but you can still ask your mess."}</p>
          {meal.swaps.length > 0 && !swapped ? (
            <fieldset>
              <legend className={labelClass}>Change a dish (free)</legend>
              <div className="space-y-1">
                <Option name="No change" checked={swap === ""} onChange={() => setSwap("")} />
                {meal.swaps.map((s) => (
                  <Option key={s.id} name={s.name} hint={s.left === null ? null : s.left === 0 ? "None left" : `${s.left} left`} disabled={s.left === 0} checked={swap === s.id} onChange={() => setSwap(s.id)} />
                ))}
              </div>
            </fieldset>
          ) : null}
          {addOns.length > 0 ? (
            <fieldset>
              <legend className={labelClass}>Add extra (charged to your bill)</legend>
              <ul className="space-y-2">
                {addOns.map((a) => {
                  const n = count[a.itemId] ?? 0;
                  const set = (v: number) => setCount({ ...count, [a.itemId]: v });
                  return (
                    <li key={a.itemId} className="flex items-center gap-3">
                      <span className="min-w-0 flex-1">{a.name} <span className="text-sm text-stone-600">{formatPaise(a.unitPricePaise)} each</span></span>
                      <Button size="icon" aria-label={`Fewer ${a.name}`} disabled={n === 0} onClick={() => set(n - 1)}>−</Button>
                      <output aria-label={`${a.name} quantity`} className="w-6 text-center tabular-nums">{n}</output>
                      <Button size="icon" aria-label={`More ${a.name}`} disabled={n >= STUDENT_PAGE.maxAddOnQuantity} onClick={() => set(n + 1)}>+</Button>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          ) : null}
          <div>
            <label htmlFor="meal-request" className={labelClass}>Anything else?</label>
            <textarea id="meal-request" rows={2} maxLength={STUDENT_PAGE.maxRequestLength} placeholder="For example: less spicy, no onion" className={textareaClass} value={request} onChange={(e) => setRequest(e.target.value)} />
            <p className={hintClass}>Your mess must accept this first.</p>
          </div>
          {save.error ? <Alert tone="error">{studentError(save.error)}</Alert> : null}
          {total > 0 ? <p className="font-semibold" aria-live="polite">Adds {formatPaise(total)} to your bill</p> : null}
          <Button type="submit" variant="primary" className="w-full" loading={save.isPending} disabled={!ready}>{total > 0 ? `Confirm, ${formatPaise(total)}` : "Confirm"}</Button>
        </form>
      )}
    </Modal>
  );
}

function Option({ name, hint = null, checked, disabled = false, onChange }: { name: string; hint?: string | null; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <label className={`flex min-h-11 items-center gap-3 rounded-lg px-2 ${disabled ? "opacity-50" : "cursor-pointer hover:bg-cream"}`}>
      <input type="radio" name="swap" className="size-4 accent-brand-600" checked={checked} disabled={disabled} onChange={onChange} />
      <span className="flex-1">{name}</span>
      {hint ? <span className="text-sm text-stone-600">{hint}</span> : null}
    </label>
  );
}

function Result({ result }: { result: CustomizeMealResult }) {
  return (
    <Alert tone={result.outcome === "REFUSED" ? "error" : result.outcome === "WAITING" ? "warning" : "success"} title={result.label}>
      {OUTCOME[result.outcome]}{result.message ? `. ${result.message}` : "."}
    </Alert>
  );
}
