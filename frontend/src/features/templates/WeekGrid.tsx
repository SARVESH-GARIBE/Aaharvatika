import { cellKey, summarize, WEEKDAYS, type DraftCell } from "./grid-state";

export interface GridMealType {
  id: string;
  name: string;
}

interface Props {
  mealTypes: GridMealType[];
  cells: Record<string, DraftCell>;
  /** Keys of cells the last save attempt found invalid. */
  invalid?: readonly string[];
  /** Absent: the grid is read-only. */
  onEdit?: (weekday: number, mealType: GridMealType) => void;
}

/**
 * The weekly plan: one row per weekday, one column per active meal type. An empty cell means nothing is
 * planned. On narrow screens the table scrolls sideways; the weekday stays visible.
 */
export function WeekGrid({ mealTypes, cells, invalid = [], onEdit }: Props) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-white shadow-card">
      <table className="w-full min-w-[36rem] border-collapse text-sm">
        <caption className="sr-only">Weekly plan: weekdays by meal type</caption>
        <thead>
          <tr className="bg-canvas/70 text-left text-xs uppercase tracking-wider">
            <th scope="col" className="sticky left-0 w-28 bg-canvas px-4 py-3 font-semibold text-slate-600">
              Day
            </th>
            {mealTypes.map((type) => (
              <th key={type.id} scope="col" className="px-4 py-3 font-semibold text-slate-600">
                {type.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WEEKDAYS.map((weekday) => (
            <tr key={weekday.day} className="border-t border-line align-top">
              <th scope="row" className="sticky left-0 bg-white px-4 py-3 text-left font-medium text-charcoal">
                <span className="sm:hidden">{weekday.short}</span>
                <span className="hidden sm:inline">{weekday.name}</span>
              </th>
              {mealTypes.map((type) => {
                const key = cellKey(weekday.day, type.id);
                const cell = cells[key];
                const names = cell?.items.map((i) => i.name.trim()).filter(Boolean) ?? [];
                const bad = invalid.includes(key);
                const content = cell ? (
                  <>
                    <span className="block text-charcoal">{summarize(names) || "Unnamed items"}</span>
                    {cell.note.trim() ? <span className="mt-1 block text-xs text-slate-600">{cell.note.trim()}</span> : null}
                  </>
                ) : (
                  <span className="text-slate-400">Nothing planned</span>
                );
                return (
                  <td key={type.id} className={`px-2 py-1.5 ${bad ? "bg-red-50" : ""}`}>
                    {onEdit ? (
                      <button
                        type="button"
                        onClick={() => onEdit(weekday.day, type)}
                        aria-label={`${cell ? "Edit" : "Plan"} ${weekday.name} ${type.name}${bad ? " (needs fixing)" : ""}`}
                        className={`block min-h-16 w-full rounded-md border px-3 py-2.5 text-left transition-colors duration-150 hover:border-brand-200 hover:bg-brand-50/60 ${
                          bad ? "border-red-400 bg-white" : cell ? "border-line bg-white shadow-card" : "border-dashed border-line-strong bg-canvas/40"
                        }`}
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="min-h-14 px-2 py-2">{content}</div>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
