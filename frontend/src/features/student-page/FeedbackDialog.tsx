import { STUDENT_PAGE, type StudentMealView } from "@aaharvatika/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { hintClass, labelClass, textareaClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { studentError } from "./student-error";
import { sendMealFeedback } from "./student-page.api";

const WORDS = ["Bad", "Poor", "Okay", "Good", "Very good"];

export function FeedbackDialog({ messId, meal, onDone, onClose }: { messId: string; meal: StudentMealView; onDone: () => void; onClose: () => void }) {
  const toast = useToast();
  const [rating, setRating] = useState(meal.feedback?.rating ?? 0);
  const [comment, setComment] = useState(meal.feedback?.comment ?? "");
  const send = useMutation({
    mutationFn: () => sendMealFeedback(messId, { date: meal.date, mealTypeId: meal.mealTypeId, rating, comment: comment.trim() || null }),
    onSuccess: () => {
      toast.show("success", "Thank you. Your mess can see your feedback.");
      onClose();
    },
    onSettled: onDone,
  });
  return (
    <Modal title={`How was ${meal.name}?`} onClose={onClose} busy={send.isPending}>
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (rating && !send.isPending) send.mutate();
        }}
      >
        <fieldset>
          <legend className={labelClass}>Your rating</legend>
          <div className="flex gap-1">
            {WORDS.map((word, i) => (
              <label key={word} className="cursor-pointer rounded-lg p-1 has-focus-visible:ring-2 has-focus-visible:ring-brand-600">
                <input type="radio" name="rating" className="sr-only" aria-label={`${i + 1} of 5, ${word}`} checked={rating === i + 1} onChange={() => setRating(i + 1)} />
                <svg viewBox="0 0 24 24" aria-hidden="true" className={`size-9 ${i < rating ? "fill-amber-500 stroke-amber-600" : "fill-none stroke-stone-400"}`} strokeWidth="1.5" strokeLinejoin="round">
                  <path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1L3.2 9.6l6.1-.8z" />
                </svg>
              </label>
            ))}
          </div>
          <p className={hintClass} aria-live="polite">{rating ? WORDS[rating - 1] : "Tap a star"}</p>
        </fieldset>
        <div>
          <label htmlFor="meal-comment" className={labelClass}>Comment (optional)</label>
          <textarea id="meal-comment" rows={3} maxLength={STUDENT_PAGE.maxCommentLength} className={textareaClass} value={comment} onChange={(e) => setComment(e.target.value)} />
          <p className={hintClass}>Your mess owner sees this with your name.</p>
        </div>
        {send.error ? <Alert tone="error">{studentError(send.error)}</Alert> : null}
        <Button type="submit" variant="primary" className="w-full" loading={send.isPending} disabled={!rating}>Send feedback</Button>
      </form>
    </Modal>
  );
}
