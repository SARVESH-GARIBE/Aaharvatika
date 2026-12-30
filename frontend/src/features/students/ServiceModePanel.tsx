import type { StudentServiceMode } from "@aaharvatika/shared";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { describeError } from "../../lib/errors";
import { cardClass } from "../../components/ui/styles";

const LABEL: Record<StudentServiceMode, string> = { DINE_IN: "Dine-in", TIFFIN: "Tiffin" };

/**
 * How this student is served. The messwala chooses; nothing is chosen for them. Dine-in students collect their meal by
 * scanning the Kitchen QR and never get WhatsApp. Tiffin students use WhatsApp and cannot use the Kitchen QR. Until it
 * is chosen the student keeps working as before, but cannot collect through the Kitchen QR.
 */
export function ServiceModePanel({ mode, whatsappConfirmed, canManage, pending, error, onChoose }: { mode: StudentServiceMode | null; whatsappConfirmed: boolean; canManage: boolean; pending: boolean; error: unknown; onChoose: (mode: StudentServiceMode) => void }) {
  return (
    <section aria-labelledby="service-mode-heading" className={`${cardClass} space-y-3 p-4`}>
      <div>
        <h2 id="service-mode-heading" className="text-base font-semibold">Meal service</h2>
        <p className="text-sm text-slate-600">
          {mode ? <>Marked as <strong>{LABEL[mode]}</strong>.</> : <>Not chosen yet. This student cannot collect through the Kitchen QR until you choose.</>}
        </p>
      </div>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={mode === "DINE_IN" ? "primary" : "secondary"} disabled={pending || mode === "DINE_IN" || whatsappConfirmed} onClick={() => onChoose("DINE_IN")}>Dine-in (Kitchen QR)</Button>
          <Button size="sm" variant={mode === "TIFFIN" ? "primary" : "secondary"} disabled={pending || mode === "TIFFIN"} onClick={() => onChoose("TIFFIN")}>Tiffin (WhatsApp)</Button>
        </div>
      ) : null}
      {whatsappConfirmed && mode !== "DINE_IN" ? <p className="text-xs text-slate-500">This student is confirmed on WhatsApp, so they can only be a tiffin student.</p> : null}
      {error ? <Alert tone="error">{describeError(error).message}</Alert> : null}
    </section>
  );
}
