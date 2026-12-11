import { MENU_LIMITS } from "@aaharvatika/shared";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button, CancelButton } from "../../components/ui/Button";
import { ArrowDownIcon, ArrowUpIcon, TrashIcon } from "../../components/ui/icons";
import { Modal } from "../../components/ui/Modal";
import { emptyItem, validateCell, weekdayName, type CellErrors, type DraftCell, type DraftItem } from "./grid-state";
import { controlBase } from "../../components/ui/styles";

interface Props {
  weekday: number;
  mealTypeId: string;
  mealTypeName: string;
  /** The cell being edited, or undefined when nothing is planned yet. */
  cell: DraftCell | undefined;
  onApply: (cell: DraftCell) => void;
  /** "Nothing planned": removes the cell from the draft. */
  onRemove: () => void;
  onClose: () => void;
}

const field = `mt-1.5 ${controlBase}`;

/**
 * Edits ONE cell of the weekly grid (one weekday, one meal type) in the local draft. Nothing is sent to
 * the server here: the whole template is saved at once from the editor.
 */
export function CellEditorDialog({ weekday, mealTypeId, mealTypeName, cell, onApply, onRemove, onClose }: Props) {
  const [note, setNote] = useState(cell?.note ?? "");
  const [items, setItems] = useState<DraftItem[]>(cell?.items.length ? cell.items.map((i) => ({ ...i })) : [emptyItem()]);
  const [errors, setErrors] = useState<CellErrors | null>(null);
  const title = `${weekdayName(weekday)} · ${mealTypeName}`;

  const update = (index: number, patch: Partial<DraftItem>) => setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const move = (index: number, by: -1 | 1) =>
    setItems((current) => {
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(index + by, 0, moved as DraftItem);
      return next;
    });

  function apply(event: FormEvent) {
    event.preventDefault();
    const candidate: DraftCell = { note, items };
    const problems = validateCell(weekday, mealTypeId, candidate);
    if (problems) {
      setErrors(problems);
      return;
    }
    onApply(candidate);
  }

  const itemError = (index: number, key: keyof DraftItem) => errors?.item[index]?.[key];

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={apply} noValidate className="space-y-4">
        <ol className="space-y-3" aria-label="Items">
          {items.map((item, index) => {
            const id = `item-${index}`;
            return (
              <li key={index} className="rounded-xl border border-line bg-canvas/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={`${id}-name`} className="text-sm font-medium text-slate-800">
                    Item {index + 1}
                  </label>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" className="rounded-full text-slate-600 hover:text-charcoal" aria-label={`Move item ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                      <ArrowUpIcon className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="rounded-full text-slate-600 hover:text-charcoal"
                      aria-label={`Move item ${index + 1} down`}
                      disabled={index === items.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDownIcon className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="rounded-full text-slate-600 hover:text-charcoal"
                      aria-label={`Remove item ${index + 1}`}
                      disabled={items.length === 1}
                      onClick={() => setItems((current) => current.filter((_, i) => i !== index))}
                    >
                      <TrashIcon className="size-4" />
                    </Button>
                  </div>
                </div>
                <input
                  id={`${id}-name`}
                  value={item.name}
                  placeholder="Poha"
                  autoComplete="off"
                  maxLength={MENU_LIMITS.itemName + 20}
                  aria-invalid={itemError(index, "name") ? true : undefined}
                  aria-describedby={itemError(index, "name") ? `${id}-name-error` : undefined}
                  onChange={(event) => update(index, { name: event.target.value })}
                  className={`${field} ${itemError(index, "name") ? "border-red-600" : "border-line-strong"}`}
                />
                {itemError(index, "name") ? (
                  <p id={`${id}-name-error`} className="mt-1 text-sm text-red-700">
                    {itemError(index, "name")}
                  </p>
                ) : null}
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <div>
                    <label htmlFor={`${id}-description`} className="text-xs text-slate-600">
                      Description (optional)
                    </label>
                    <input
                      id={`${id}-description`}
                      value={item.description}
                      autoComplete="off"
                      maxLength={MENU_LIMITS.itemDescription + 20}
                      aria-invalid={itemError(index, "description") ? true : undefined}
                      onChange={(event) => update(index, { description: event.target.value })}
                      className={`${field} ${itemError(index, "description") ? "border-red-600" : "border-line-strong"}`}
                    />
                    {itemError(index, "description") ? <p className="mt-1 text-sm text-red-700">{itemError(index, "description")}</p> : null}
                  </div>
                  <div>
                    <label htmlFor={`${id}-note`} className="text-xs text-slate-600">
                      Note (optional, e.g. allergens)
                    </label>
                    <input
                      id={`${id}-note`}
                      value={item.note}
                      autoComplete="off"
                      maxLength={MENU_LIMITS.itemNote + 20}
                      aria-invalid={itemError(index, "note") ? true : undefined}
                      onChange={(event) => update(index, { note: event.target.value })}
                      className={`${field} ${itemError(index, "note") ? "border-red-600" : "border-line-strong"}`}
                    />
                    {itemError(index, "note") ? <p className="mt-1 text-sm text-red-700">{itemError(index, "note")}</p> : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>

        <Button disabled={items.length >= MENU_LIMITS.itemsPerMeal} onClick={() => setItems((current) => [...current, emptyItem()])}>
          Add item
        </Button>
        {items.length >= MENU_LIMITS.itemsPerMeal ? <p className="text-xs text-slate-600">A meal can have at most {MENU_LIMITS.itemsPerMeal} items.</p> : null}

        <div>
          <label htmlFor="cell-note" className="text-sm font-medium text-slate-800">
            Meal note <span className="font-normal text-slate-600">(optional)</span>
          </label>
          <input
            id="cell-note"
            value={note}
            autoComplete="off"
            placeholder="Served with pickle"
            maxLength={MENU_LIMITS.mealNote + 20}
            aria-invalid={errors?.note ? true : undefined}
            onChange={(event) => setNote(event.target.value)}
            className={`${field} ${errors?.note ? "border-red-600" : "border-line-strong"}`}
          />
          {errors?.note ? <p className="mt-1 text-sm text-red-700">{errors.note}</p> : null}
        </div>

        {errors?.items ? <Alert tone="error">{errors.items}</Alert> : null}
        {errors && !errors.items && !errors.note && Object.keys(errors.item).length === 0 ? <Alert tone="error">Please check the items and try again.</Alert> : null}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:items-center">
          {cell ? (
            <Button variant="ghost" className="text-red-800 sm:mr-auto" onClick={onRemove}>
              Nothing planned
            </Button>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:ml-auto sm:flex-row">
            <CancelButton onClick={onClose} />
            <Button type="submit" variant="primary">
              Done
            </Button>
          </div>
        </div>
        <p className="text-xs text-slate-600">Changes are kept in this template until you save it.</p>
      </form>
    </Modal>
  );
}
