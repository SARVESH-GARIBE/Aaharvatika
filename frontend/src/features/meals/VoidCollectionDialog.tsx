import { VOID_REASON_MAX, VOID_REASON_MIN, voidCollectionRequestSchema, type MealCollectionView } from "@aaharvatika/shared";
import { useId, useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { fieldErrorClass, hintClass, labelClass, textareaClass } from "../../components/ui/styles";
import { ApiError } from "../../lib/api-client";
import { formatMenuDate } from "../menu-days/day-state";
import { describeCollectionError } from "./collection-errors";
import { useVoidCollection } from "./meals.queries";

/**
 * Voids one collection: a reason is required, and the consequences are spelled out before the messwala
 * confirms. The server appends a void record; the collection itself is never changed or deleted.
 */
export function VoidCollectionDialog({ messId, collection, onClose, onDone }: { messId: string; collection: MealCollectionView; onClose: () => void; onDone: (outcome: "voided" | "already-voided") => void }) {
  const action = useVoidCollection(messId, collection.id);
  const [reason, setReason] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const reasonId = useId();
  const hintId = useId();
  const errorId = useId();

  function confirm() {
    const parsed = voidCollectionRequestSchema.safeParse({ reason });
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? `Give a reason of at least ${VOID_REASON_MIN} characters`);
      return;
    }
    action.mutate(parsed.data.reason, {
      onSuccess: () => onDone("voided"),
      // Someone else voided it meanwhile: the detail is refreshed, and the dialog explains why.
      onError: (error) => {
        if (error instanceof ApiError && error.code === "ALREADY_VOIDED") onDone("already-voided");
      },
    });
  }

  const failure = action.error && !(action.error instanceof ApiError && action.error.code === "ALREADY_VOIDED") ? describeCollectionError(action.error) : null;

  return (
    <Modal title="Void this collection?" onClose={onClose} busy={action.isPending}>
      <div className="space-y-4 text-sm text-slate-700">
        <p>
          <span className="font-semibold text-charcoal">{collection.studentName}</span> · {collection.mealName} · {formatMenuDate(collection.date, "short")}
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>The collection stays in the history, marked as voided. It is never changed or deleted.</li>
          <li>It no longer counts as served. The student can collect this meal again with a new meal pass.</li>
          <li>A void cannot be undone.</li>
        </ul>
        <div>
          <label htmlFor={reasonId} className={labelClass}>
            Reason (required)
          </label>
          <textarea
            id={reasonId}
            rows={3}
            value={reason}
            maxLength={VOID_REASON_MAX}
            onChange={(e) => {
              setReason(e.target.value);
              if (fieldError) setFieldError(null);
            }}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${hintId} ${errorId}` : hintId}
            className={textareaClass}
          />
          <p id={hintId} className={hintClass}>
            For example: “Scanned the wrong student's pass”. {VOID_REASON_MIN}–{VOID_REASON_MAX} characters; kept with the record.
          </p>
          {fieldError ? (
            <p id={errorId} className={fieldErrorClass}>
              {fieldError}
            </p>
          ) : null}
        </div>
      </div>
      {failure ? (
        <Alert tone="error" className="mt-4">
          {failure.message}
          {failure.requestId ? <span className="mt-1 block text-xs opacity-75">Reference: {failure.requestId}</span> : null}
        </Alert>
      ) : null}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button onClick={onClose} disabled={action.isPending}>
          Cancel
        </Button>
        <Button variant="danger" loading={action.isPending} onClick={confirm}>
          Void collection
        </Button>
      </div>
    </Modal>
  );
}
