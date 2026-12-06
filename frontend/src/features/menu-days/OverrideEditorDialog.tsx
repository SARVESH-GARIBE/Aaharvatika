import { MENU_LIMITS, type MealContentView, type SetOverrideRequest } from "@aaharvatika/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ArrowDownIcon, ArrowUpIcon, TrashIcon } from "../../components/ui/icons";
import { Modal } from "../../components/ui/Modal";
import { buildOverride, draftFrom, emptyDraftItem, type DraftErrors, type OverrideDraft } from "./day-state";
import { controlBase } from "../../components/ui/styles";

interface Props {
  title: string;
  /** What the meal serves now; the editor starts from it. */
  start: MealContentView | null;
  pending: boolean;
  /** A message from the last failed save, if any. */
  error: { message: string; requestId?: string } | null;
  /** The meal locked while editing: everything stays on screen, but nothing can be saved. */
  locked: boolean;
  onSave: (body: SetOverrideRequest) => void;
  onClose: () => void;
  /** Told whenever the draft starts or stops differing from what the editor opened with. */
  onDirtyChange?: (dirty: boolean) => void;
}

const field = `mt-1.5 ${controlBase}`;
type ItemField = "name" | "description" | "note";

/**
 * Edits one meal's menu for ONE date. Saving sends it to the server at once as that day's override; the
 * template and anything already published are not changed.
 */
export function OverrideEditorDialog({ title, start, pending, error, locked, onSave, onClose, onDirtyChange }: Props) {
  const [initial] = useState<OverrideDraft>(() => draftFrom(start));
  const [draft, setDraft] = useState<OverrideDraft>(initial);
  const [errors, setErrors] = useState<DraftErrors | null>(null);
  /** Asking "discard your changes?" after a close attempt with unsaved changes. */
  const [asking, setAsking] = useState(false);
  const disabled = locked || pending || asking;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => reportDirty.current?.(dirty), [dirty]);
  useEffect(() => () => reportDirty.current?.(false), []);

  /**
   * Every way of closing (Cancel, Close, Escape, a click outside) comes here. With unsaved changes it asks
   * first; while asking, Escape or a click outside means "keep editing". The draft stays until discarded.
   */
  const requestClose = () => {
    if (asking) setAsking(false);
    else if (dirty) setAsking(true);
    else onClose();
  };

  const update = (index: number, patch: Partial<OverrideDraft["items"][number]>) =>
    setDraft((d) => ({ ...d, items: d.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  const move = (index: number, by: -1 | 1) =>
    setDraft((d) => {
      const items = [...d.items];
      const [moved] = items.splice(index, 1);
      if (moved) items.splice(index + by, 0, moved);
      return { ...d, items };
    });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    const built = buildOverride(draft);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors(null);
    onSave(built.body);
  }

  const itemError = (index: number, key: ItemField) => errors?.item[index]?.[key];
  const input = (index: number, key: ItemField, label: string, max: number, placeholder?: string) => {
    const id = `override-item-${index}-${key}`;
    const message = itemError(index, key);
    return (
      <div>
        <label htmlFor={id} className={key === "name" ? "sr-only" : "text-xs text-slate-600"}>
          {label}
        </label>
        <input
          id={id}
          value={draft.items[index]?.[key] ?? ""}
          disabled={disabled}
          autoComplete="off"
          placeholder={placeholder}
          maxLength={max + 20}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? `${id}-error` : undefined}
          onChange={(event) => update(index, { [key]: event.target.value })}
          className={`${field} ${message ? "border-red-600" : "border-line-strong"}`}
        />
        {message ? (
          <p id={`${id}-error`} className="mt-1 text-sm text-red-700">
            {message}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <Modal title={title} onClose={requestClose} busy={pending}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {locked ? (
          <Alert tone="warning" title="This meal is now final">
            Its menu locked 30 minutes before service, so your changes cannot be saved. They are still shown here so nothing you typed is lost.
          </Alert>
        ) : null}
        <ol className="space-y-3" aria-label="Items">
          {draft.items.map((_, index) => (
            <li key={index} className="space-y-2 rounded-lg border border-line bg-canvas/40 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-800" aria-hidden="true">
                  Item {index + 1}
                </span>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" className="rounded-full text-slate-600 hover:text-charcoal" aria-label={`Move item ${index + 1} up`} disabled={disabled || index === 0} onClick={() => move(index, -1)}>
                    <ArrowUpIcon className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-full text-slate-600 hover:text-charcoal"
                    aria-label={`Move item ${index + 1} down`}
                    disabled={disabled || index === draft.items.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDownIcon className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-full text-slate-600 hover:text-charcoal"
                    aria-label={`Remove item ${index + 1}`}
                    disabled={disabled || draft.items.length === 1}
                    onClick={() => setDraft((d) => ({ ...d, items: d.items.filter((__, i) => i !== index) }))}
                  >
                    <TrashIcon className="size-4" />
                  </Button>
                </div>
              </div>
              {input(index, "name", `Item ${index + 1}`, MENU_LIMITS.itemName, "Poha")}
              <div className="grid gap-2 sm:grid-cols-2">
                {input(index, "description", "Description (optional)", MENU_LIMITS.itemDescription)}
                {input(index, "note", "Note (optional, e.g. allergens)", MENU_LIMITS.itemNote)}
              </div>
            </li>
          ))}
        </ol>

        <Button disabled={disabled || draft.items.length >= MENU_LIMITS.itemsPerMeal} onClick={() => setDraft((d) => ({ ...d, items: [...d.items, emptyDraftItem()] }))}>
          Add item
        </Button>
        {draft.items.length >= MENU_LIMITS.itemsPerMeal ? <p className="text-xs text-slate-600">A meal can have at most {MENU_LIMITS.itemsPerMeal} items.</p> : null}

        <div>
          <label htmlFor="override-note" className="text-sm font-medium text-slate-800">
            Meal note <span className="font-normal text-slate-600">(optional)</span>
          </label>
          <input
            id="override-note"
            value={draft.note}
            disabled={disabled}
            autoComplete="off"
            placeholder="Served with pickle"
            maxLength={MENU_LIMITS.mealNote + 20}
            aria-invalid={errors?.note ? true : undefined}
            onChange={(event) => setDraft((d) => ({ ...d, note: event.target.value }))}
            className={`${field} ${errors?.note ? "border-red-600" : "border-line-strong"}`}
          />
          {errors?.note ? <p className="mt-1 text-sm text-red-700">{errors.note}</p> : null}
        </div>

        {errors?.items ? <Alert tone="error">{errors.items}</Alert> : null}
        {error && !locked ? (
          <Alert tone="error" title="Not saved">
            <p>{error.message}</p>
            {error.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {error.requestId}</span> : null}
          </Alert>
        ) : null}

        {asking ? (
          <div role="alertdialog" aria-labelledby="discard-title" aria-describedby="discard-text" className="space-y-3 rounded-md border border-warning-200 bg-warning-50 p-3">
            <p id="discard-title" className="font-semibold text-warning-900">
              Discard unsaved changes?
            </p>
            <p id="discard-text" className="text-sm text-warning-900">
              Your changes to this meal have not been saved.
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button data-autofocus autoFocus onClick={() => setAsking(false)}>
                Keep editing
              </Button>
              <Button variant="danger" onClick={onClose}>
                Discard changes
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
            <Button onClick={requestClose} disabled={pending}>
              {locked ? "Close" : "Cancel"}
            </Button>
            {!locked ? (
              <Button type="submit" variant="primary" loading={pending}>
                Save for this day
              </Button>
            ) : null}
          </div>
        )}
        <p className="text-xs text-slate-600">This changes only this date. The template and anything already published stay as they are.</p>
      </form>
    </Modal>
  );
}
