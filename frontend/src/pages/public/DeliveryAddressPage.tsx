import { Alert } from "../../components/ui/Alert";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass } from "../../components/ui/styles";
import { AddressForm } from "../../features/delivery/AddressForm";
import { usePublicAddress, useSavePublicAddress } from "../../features/delivery/delivery.queries";
import { formatDateTime } from "../../lib/format";
import { useParams } from "react-router";
import { LinkProblem, StudentShell } from "./delivery-shared";

/**
 * Where a student sets their own delivery address, from a separate link their mess shares. The link edits only this
 * student's address and nothing else, and a tracking link cannot open it (the server tells the two kinds apart).
 */
export function DeliveryAddressPage() {
  const { token = "" } = useParams();
  const q = usePublicAddress(token);
  const save = useSavePublicAddress(token);
  const view = q.data;

  return (
    <StudentShell eyebrow={view?.messName ?? "Aaharvatika"} title={view ? `Hi ${view.studentFirstName}` : "Delivery address"}>
      {q.isPending ? (
        <ListSkeleton label="Loading your address…" rows={3} />
      ) : q.isError ? (
        <LinkProblem error={q.error} retry={() => void q.refetch()} />
      ) : view ? (
        <section className={`${cardClass} space-y-4 p-5`} aria-label="Delivery address">
          <p className="text-sm text-slate-700">Tell {view.messName} where to bring your meals. Only your mess and your delivery partner see this.</p>
          {view.saved ? null : <Alert tone="info">You have not saved an address yet.</Alert>}
          {/* Keyed by the saved state, so a successful save shows exactly what the server kept. */}
          <AddressForm key={JSON.stringify(view.address)} initial={view.address} pending={save.isPending} error={save.error} saved={save.isSuccess} onSubmit={(value) => save.mutate(value)} />
          <p className="text-xs text-slate-500">Meals already planned for you keep the address they were planned with. This private link works until {formatDateTime(view.expiresAt)}. Do not share it.</p>
        </section>
      ) : null}
    </StudentShell>
  );
}
