import { MAX_SHORTAGE_ITEMS, type ShortageView, type TodayMealView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { useToast } from "../../components/ui/Toast";
import { describeError } from "../../lib/errors";
import { FormDialog } from "../billing/ui";
import { listKitchenShortages, reportShortage } from "./shortages.api";
import { SHORTAGE_STATUS } from "./labels";

const KEY = ["kitchen", "shortages"] as const;

/**
 * The kitchen reports that a meal, or some of its published items, ran short (D13). Nothing is sent to students
 * until a messwala authorizes it. Only meals that are published, open and not over can be reported.
 */
export function KitchenShortages({ meals }: { meals: TodayMealView[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: KEY, queryFn: ({ signal }) => listKitchenShortages(signal), refetchInterval: 60_000 });
  const report = useMutation({ mutationFn: reportShortage, onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
  const [open, setOpen] = useState(false);
  const reportable = meals.filter((m) => m.menu && !m.closure && m.service && m.service.phase !== "ENDED");

  return (
    <section aria-labelledby="shortage-heading" className="rounded-lg border border-line bg-white shadow-card p-5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="shortage-heading" className="text-base font-semibold">
          Shortages
        </h2>
        <Button
          variant="primary"
          disabled={reportable.length === 0}
          onClick={() => {
            report.reset();
            setOpen(true);
          }}
        >
          Report shortage
        </Button>
      </div>
      <p className="text-sm text-slate-600">The messwala decides whether students who have not collected yet are told on WhatsApp.</p>
      {list.isError ? <p className="mt-2 text-sm text-red-800">{describeError(list.error).message}</p> : null}
      {list.data && list.data.items.length > 0 ? (
        <ul aria-label="Reported today" className="mt-3 divide-y divide-line">
          {list.data.items.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="flex-1">{describeShortage(s)}</span>
              <Badge tone={SHORTAGE_STATUS[s.status].tone}>{SHORTAGE_STATUS[s.status].label}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {open ? (
        <ReportDialog
          meals={reportable}
          pending={report.isPending}
          error={report.error}
          onClose={() => setOpen(false)}
          onSubmit={(body) =>
            report.mutate(body, {
              onSuccess: () => {
                setOpen(false);
                toast.show("success", "Shortage reported to the messwala.");
              },
            })
          }
        />
      ) : null}
    </section>
  );
}

export const describeShortage = (s: Pick<ShortageView, "mealName" | "itemNames">) => (s.itemNames.length ? `${s.mealName}: ${s.itemNames.join(", ")}` : `${s.mealName}: the whole meal`);

function ReportDialog({ meals, pending, error, onClose, onSubmit }: { meals: TodayMealView[]; pending: boolean; error: unknown; onClose: () => void; onSubmit: (b: { mealTypeId: string; itemNames: string[] }) => void }) {
  const [mealTypeId, setMealTypeId] = useState(meals[0]?.mealTypeId ?? "");
  const [items, setItems] = useState<string[]>([]);
  const meal = meals.find((m) => m.mealTypeId === mealTypeId);
  return (
    <FormDialog title="Report a shortage" onClose={onClose} pending={pending} error={error} submitLabel="Report shortage" onSubmit={() => onSubmit({ mealTypeId, itemNames: items })}>
      <fieldset>
        <legend className="mb-1 font-medium text-charcoal">Meal</legend>
        <div className="flex flex-wrap gap-3">
          {meals.map((m) => (
            <label key={m.mealTypeId} className="flex items-center gap-2">
              <input
                type="radio"
                name="meal"
                checked={m.mealTypeId === mealTypeId}
                onChange={() => {
                  setMealTypeId(m.mealTypeId);
                  setItems([]);
                }}
              />
              {m.name}
            </label>
          ))}
        </div>
      </fieldset>
      {meal?.menu ? (
        <fieldset>
          <legend className="mb-1 font-medium text-charcoal">What ran short? Leave all unticked for the whole meal.</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {meal.menu.items.map((i) => (
              <label key={i.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={items.includes(i.name)}
                  disabled={!items.includes(i.name) && items.length >= MAX_SHORTAGE_ITEMS}
                  onChange={(e) => setItems((cur) => (e.target.checked ? [...cur, i.name] : cur.filter((n) => n !== i.name)))}
                />
                {i.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <p>Nothing is sent to students now. The menu is not changed.</p>
    </FormDialog>
  );
}
