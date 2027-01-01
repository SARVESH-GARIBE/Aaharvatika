import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { KitchenQrPanel } from "../../features/student-access/KitchenQrPanel";
import { useKitchenQrForKitchen } from "../../features/student-access/student-access.queries";
import { describeError } from "../../lib/errors";

/** The mess's Kitchen QR for the kitchen staff to show near the counter. Read only: the messwala creates and replaces it. */
export function KitchenQrPage() {
  const qr = useKitchenQrForKitchen();
  if (qr.isPending) return <ListSkeleton label="Loading the Kitchen QR…" rows={1} />;
  if (qr.isError) {
    return (
      <>
        <Alert tone="error">{describeError(qr.error).message}</Alert>
        <Button onClick={() => void qr.refetch()}>Try again</Button>
      </>
    );
  }
  return (
    <section aria-label="Kitchen QR" className="space-y-3">
      <h1 className="text-xl font-semibold text-charcoal">Kitchen QR</h1>
      <p className="text-sm text-slate-600">Students scan this to open their own dashboard. Show it where they can scan it.</p>
      {qr.data.qr ? <KitchenQrPanel qr={qr.data.qr} messName={qr.data.messName} /> : <Alert tone="info" title="No Kitchen QR yet">Ask your messwala to create it.</Alert>}
    </section>
  );
}
