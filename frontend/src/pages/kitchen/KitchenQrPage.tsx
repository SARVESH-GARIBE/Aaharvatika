import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass } from "../../components/ui/styles";
import { kitchenQrUrl } from "../../features/dine-in/dine-in.api";
import { useKitchenQrForKitchen } from "../../features/dine-in/dine-in.queries";
import { QrDisplay } from "../../features/dine-in/QrDisplay";
import { kitchenRefusal } from "../../features/kitchen/kitchen-refusals";
import { describeError } from "../../lib/errors";

/**
 * The kitchen QR for the dining counter, as the messwala made it: view it, download it, print it, and come back to it
 * any time (this is where the "Kitchen QR" notification opens). Kitchen staff cannot change or replace it.
 */
export function KitchenQrPage() {
  const qr = useKitchenQrForKitchen();
  const refusal = qr.isError ? kitchenRefusal(qr.error) : null;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Kitchen QR</h1>
      <section className={`${cardClass} space-y-3 p-5`} aria-label="Kitchen QR code">
        {qr.isPending ? (
          <ListSkeleton label="Loading the QR code…" rows={1} />
        ) : refusal ? (
          <Alert tone="warning" title={refusal.title}>{refusal.text}</Alert>
        ) : qr.isError ? (
          <>
            <Alert tone="error">{describeError(qr.error).message}</Alert>
            <Button onClick={() => void qr.refetch()}>Try again</Button>
          </>
        ) : qr.data.qr ? (
          <>
            <p className="text-sm text-slate-600">Print this and put it where students eat. Students scan it with their phone camera to see their own meals.</p>
            <QrDisplay messName={qr.data.messName} url={kitchenQrUrl(qr.data.qr.token)} />
          </>
        ) : (
          <Alert tone="info" title="No Kitchen QR yet">Your Messwala has not made one, or has turned it off. You will be notified when it is ready.</Alert>
        )}
      </section>
    </div>
  );
}
