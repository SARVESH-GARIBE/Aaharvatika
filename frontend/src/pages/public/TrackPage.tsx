import { useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useConfirmReceipt, useTracking } from "../../features/delivery/delivery.queries";
import { DeliveryPanel } from "../../features/delivery/DeliveryPanel";
import { formatDateTime } from "../../lib/format";
import { LinkProblem, StudentShell } from "./delivery-shared";

/**
 * The student's tracking page, opened from the link the mess shares. No account. The server decides what this link may
 * show: the student's own first name, the delivery's status, and the partner's position only while it is on the way
 * and fresh. Everything about the time is an estimate and says so; when the server could not give an honest one, the
 * page says why instead of guessing.
 */
export function TrackPage() {
  const { token = "" } = useParams();
  const q = useTracking(token);
  const confirm = useConfirmReceipt(token);
  const view = q.data;

  return (
    <StudentShell eyebrow={view?.messName ?? "Aaharvatika"} title={view ? `Hi ${view.studentFirstName}` : "Your delivery"}>
      {q.isPending ? (
        <ListSkeleton label="Loading your delivery…" rows={2} />
      ) : q.isError && !view ? (
        <LinkProblem error={q.error} retry={() => void q.refetch()} />
      ) : view ? (
        <>
          {q.isError ? <Alert tone="warning">Could not refresh just now. This is the last information we have, from {formatDateTime(new Date(q.dataUpdatedAt).toISOString())}.</Alert> : null}
          <DeliveryPanel view={view} confirm={{ pending: confirm.isPending, isError: confirm.isError, error: confirm.error, onConfirm: () => confirm.mutate() }} />
          <p className="text-xs text-slate-500">This private link works until {formatDateTime(view.expiresAt)}. Do not share it.</p>
        </>
      ) : null}
    </StudentShell>
  );
}
