import type { ScanOutcome, ScanReason } from "@aaharvatika/shared";
import { Alert } from "../../components/ui/Alert";

const WHY: Record<ScanReason, string> = {
  TOO_EARLY: "has not opened yet.",
  WINDOW_OVER: "time is over.",
  CLOSED: "is closed today.",
  NOT_SERVED: "is not served today.",
  NOT_INCLUDED: "is not part of your plan. Please ask your mess.",
  NO_MEAL_TODAY: "No meal is being served right now.",
};

/** What a scan did, in words. The server decided it; this only says it. A scan is the collection: there is no button for it. */
export function ScanResult({ scan }: { scan: ScanOutcome }) {
  const meal = scan.meal?.mealName ?? "Meal";
  if (scan.outcome === "COLLECTED") return <Alert tone="success" title={`${meal} collected`}>Your meal is recorded. Enjoy!</Alert>;
  if (scan.outcome === "ALREADY_COLLECTED") return <Alert tone="info" title={`${meal} already collected`}>It was recorded earlier. Nothing new was added.</Alert>;
  const reason = scan.reason ?? "NO_MEAL_TODAY";
  return (
    <Alert tone="warning" title="Nothing was recorded">
      {reason === "NO_MEAL_TODAY" ? WHY[reason] : `${meal} ${WHY[reason]}`}
    </Alert>
  );
}
