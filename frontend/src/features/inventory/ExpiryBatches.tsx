import type { InventoryBatchView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { cardClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { formatMenuDate } from "../menu-days/day-state";
import { discardBatch, listBatches, markBatchUsed } from "./inventory.api";
import { amountText } from "./InventoryParts";
import { inventoryKeys } from "./inventory.queries";

/** Purchases with an expiry date that is near or past. Stock totals are not tracked per batch. */
export function ExpiryBatches({ messId }: { messId: string }) {
  const batches = useQuery({ queryKey: [...inventoryKeys.root(messId), "batches"], queryFn: ({ signal }) => listBatches(messId, signal) });

  if (batches.isPending) return null;
  if (batches.isError) {
    return (
      <Alert tone="error" title="Could not load expiry dates">
        {describeError(batches.error).message}
      </Alert>
    );
  }
  const items = batches.data.items ?? [];
  const groups = [
    { title: "Expired", list: items.filter((b) => b.state === "EXPIRED") },
    { title: "Expiring soon", list: items.filter((b) => b.state === "EXPIRING") },
  ].filter((g) => g.list.length > 0);
  const later = items.filter((b) => b.state === "LATER").length;
  if (items.length === 0) return null;

  return (
    <section aria-label="Expiry" className={`${cardClass} space-y-3 p-4`}>
      <h2 className="text-base font-semibold">Expiry</h2>
      {groups.map((g) => (
        <div key={g.title}>
          <h3 className="text-sm font-medium text-slate-600">{g.title}</h3>
          <ul aria-label={g.title} className="divide-y divide-line">
            {g.list.map((b) => (
              <Batch key={b.id} batch={b} messId={messId} />
            ))}
          </ul>
        </div>
      ))}
      <p className="text-xs text-slate-500">
        {later ? `${later} more batch${later === 1 ? "" : "es"} expiring later. ` : ""}Marking a batch used changes no stock: record what you use as usual.
      </p>
    </section>
  );
}

function Batch({ batch, messId }: { batch: InventoryBatchView; messId: string }) {
  const client = useQueryClient();
  const [discarding, setDiscarding] = useState(false);
  const [confirmingUsed, setConfirmingUsed] = useState(false);
  const most = Number(batch.quantity) < Number(batch.inStock) ? batch.quantity : batch.inStock;
  const [quantity, setQuantity] = useState(most);
  const [reason, setReason] = useState("Expired");
  const refresh = () => client.invalidateQueries({ queryKey: inventoryKeys.root(messId) });
  const used = useMutation({ mutationFn: () => markBatchUsed(messId, batch.id), onSuccess: refresh });
  const discard = useMutation({ mutationFn: () => discardBatch(messId, batch.id, { quantity: quantity.trim(), reason: reason.trim() }), onSuccess: refresh });
  const failed = used.error ?? discard.error;

  return (
    <li className="space-y-2 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1">
          <Link to={batch.itemId} className={linkClass}>
            {batch.itemName}
          </Link>
          <span className="text-slate-600">
            {" "}
            · {amountText(batch.quantity, batch.unit)} received {formatMenuDate(batch.receivedOn, "short")}
          </span>
        </p>
        <Badge tone={batch.state === "EXPIRED" ? "danger" : "warning"}>{`${batch.state === "EXPIRED" ? "Expired" : "Expires"} ${formatMenuDate(batch.expiresOn, "short")}`}</Badge>
        <span className="flex gap-2">
          <Button size="xs" aria-label={`Mark ${batch.itemName} batch used`} onClick={() => (used.reset(), setConfirmingUsed(true))}>
            Used up
          </Button>
          <Button size="xs" aria-label={`Discard ${batch.itemName} batch`} onClick={() => setDiscarding(!discarding)}>
            Discard
          </Button>
        </span>
      </div>
      {discarding ? (
        <div className="space-y-2 rounded-xl border border-line bg-canvas p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={labelClass}>
              Quantity thrown away
              <input inputMode="decimal" className={inputClass} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </label>
            <label className={labelClass}>
              Reason
              <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-slate-600">This records wastage and takes it off the stock ({amountText(batch.inStock, batch.unit)} in stock now).</p>
          <Button size="sm" variant="danger" loading={discard.isPending} disabled={!(Number(quantity) > 0) || reason.trim().length < 3} onClick={() => discard.mutate()}>
            Record wastage
          </Button>
        </div>
      ) : null}
      {failed && !confirmingUsed ? <Alert tone="error">{describeError(failed).message}</Alert> : null}
      {confirmingUsed ? (
        <ConfirmDialog
          title={`Mark ${batch.itemName} batch as used up?`}
          confirmLabel="Mark used up"
          pending={used.isPending}
          error={used.error}
          onCancel={() => setConfirmingUsed(false)}
          onConfirm={() => used.mutate(undefined, { onSuccess: () => setConfirmingUsed(false) })}
        >
          <p>This stops the expiry alerts for this batch. It cannot be undone, because a batch's status is permanent once it is changed.</p>
          <p>It changes no stock: record what you used as usual.</p>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}
