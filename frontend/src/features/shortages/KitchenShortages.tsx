import { MAX_SHORTAGE_ITEMS, type ShortageStatus, type ShortageView, type TodayMealView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { WarningIcon } from "../../components/ui/icons";
import { useToast } from "../../components/ui/Toast";
import { describeError } from "../../lib/errors";
import { Pill, type PillTone } from "../billing/look";
import { FormDialog } from "../billing/ui";
import { formatTimeIn } from "../menu-days/day-state";
import { listKitchenShortages, reportShortage } from "./shortages.api";
import { SHORTAGE_STATUS } from "./labels";

const KEY = ["kitchen", "shortages"] as const;
const STATUS_TONE: Record<ShortageStatus, PillTone> = { REPORTED: "amber", AUTHORIZED: "leaf", DISMISSED: "stone" };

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
    <section aria-labelledby="shortage-heading" className="flex flex-col gap-3 rounded-[1.75rem] border border-[#efe6da] bg-white px-5.5 py-5">
      <h2 id="shortage-heading" className="font-display text-[1.375rem] font-semibold text-charcoal">
        Shortages
      </h2>
      <button
        type="button"
        disabled={reportable.length === 0}
        onClick={() => {
          report.reset();
          setOpen(true);
        }}
        className="inline-flex min-h-[3.25rem] items-center justify-center gap-2.5 rounded-[1.125rem] bg-brand-600 px-4 text-base font-semibold text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <WarningIcon className="size-5" />
        Something ran out
      </button>
      <p className="text-xs text-[#6b6158]">{reportable.length === 0 ? "No meal is open to report right now." : "The messwala is told straight away. Nothing is sent to students yet."}</p>
      {list.isError ? <p className="text-sm text-red-800">{describeError(list.error).message}</p> : null}
      {list.data && list.data.items.length > 0 ? (
        <ul aria-label="Reported today" className="flex flex-col gap-2">
          {list.data.items.map((s) => (
            <li key={s.id} className="flex items-center gap-2.5 rounded-2xl bg-cream px-3.5 py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <strong className="block text-charcoal">{describeShortage(s)}</strong>
                <span className="text-xs text-[#6b6158]">{`${formatTimeIn(s.reportedAt, list.data.timeZone)} · ${s.reportedByName}`}</span>
              </span>
              <Pill tone={STATUS_TONE[s.status]}>{SHORTAGE_STATUS[s.status].label}</Pill>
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
