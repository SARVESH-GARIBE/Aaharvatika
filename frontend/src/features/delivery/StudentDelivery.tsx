import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { describeError } from "../../lib/errors";
import { useConfirmOwnReceipt, useOwnDelivery } from "./delivery.queries";
import { DeliveryPanel } from "./DeliveryPanel";

/**
 * The signed-in student's own delivery for one mess. The server answers only about the student the session belongs to
 * (and only for a mess they are an active student of), so nothing here chooses whose delivery is shown.
 */
export function StudentDelivery({ messId }: { messId: string }) {
  const q = useOwnDelivery(messId);
  const confirm = useConfirmOwnReceipt(messId);
  const delivery = q.data?.delivery ?? null;

  if (q.isPending) return <ListSkeleton label="Loading your delivery" rows={1} />;
  if (q.isError && !q.data) {
    return (
      <Alert tone="error" title="Your delivery could not be loaded">
        {describeError(q.error).message}
        <Button className="mt-3" onClick={() => void q.refetch()}>
          Try again
        </Button>
      </Alert>
    );
  }
  if (!delivery) return <p className="text-sm text-stone-600">No delivery is planned for you right now.</p>;
  return (
    <section aria-label="Your delivery" className="space-y-3">
      <h2 className="text-lg font-semibold">Your delivery</h2>
      {q.isError ? <Alert tone="warning">Could not refresh just now. This is the last information we have.</Alert> : null}
      <DeliveryPanel view={delivery} confirm={{ pending: confirm.isPending, isError: confirm.isError, error: confirm.error, onConfirm: () => confirm.mutate(delivery.stopId) }} />
    </section>
  );
}
