import type { InventoryBatchView } from "@aaharvatika/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ClockIcon } from "../../components/ui/icons";
import { inputClass, labelClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { Pill } from "../billing/look";
import { formatMenuDate } from "../menu-days/day-state";
import { discardBatch, markBatchUsed } from "./inventory.api";
import { amountText } from "./InventoryParts";
import { inventoryKeys, useBatches } from "./inventory.queries";

/**
 * Purchases with an expiry date. On the stock page: the ones expired or expiring within a week ("Use before it spoils").
 * On an ingredient's page (itemId): all of that ingredient's open batches. Stock totals are not tracked per batch.
 */
export function ExpiryBatches({ messId, itemId }: { messId: string; itemId?: string }) {
  const batches = useBatches(messId);

  if (batches.isPending) return null;
  if (batches.isError) {
    return (
      <Alert tone="error" title="Could not load expiry dates">
        {describeError(batches.error).message}
      </Alert>
    );
  }
  const items = (batches.data.items ?? []).filter((b) => !itemId || b.itemId === itemId);
  if (items.length === 0) return null;

  const groups = itemId
    ? [{ title: "Batches", list: items }]
    : [
        { title: "Expired", list: items.filter((b) => b.state === "EXPIRED") },
        { title: "Expiring soon", list: items.filter((b) => b.state === "EXPIRING") },
      ].filter((g) => g.list.length > 0);
  const later = itemId ? 0 : items.filter((b) => b.state === "LATER").length;

  return (
    <section aria-label={itemId ? "Batches" : "Expiry"} className="space-y-3 rounded-3xl border border-[#f0e6d8] bg-cream px-5 py-[1.125rem]">
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl border border-[#f0ddb5] bg-[#fdf6e9] text-[#8a5a12]">
          <ClockIcon className="size-[1.125rem]" />
        </span>
        <div>
          <h2 className="font-display text-xl font-semibold text-charcoal">{itemId ? "Batches" : "Use before it spoils"}</h2>
          <p className="text-xs text-[#6b6158]">
            {itemId ? "Purchases that had an expiry date" : `Next 7 days${later ? ` · ${later} more batch${later === 1 ? "" : "es"} expiring later` : ""}`}
          </p>
        </div>
      </div>
      {groups.map((g) => (
        <div key={g.title}>
          {itemId ? null : <h3 className="sr-only">{g.title}</h3>}
          <ul aria-label={g.title} className="space-y-2.5">
            {g.list.map((b) => (
              <Batch key={b.id} batch={b} messId={messId} linkName={!itemId} />
            ))}
          </ul>
        </div>
      ))}
      <p className="text-xs text-[#6b6158]">Marking a batch used changes no stock: record what you use as usual.</p>
    </section>
  );
}

function Batch({ batch, messId, linkName }: { batch: InventoryBatchView; messId: string; linkName: boolean }) {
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
  const expired = batch.state === "EXPIRED";

  return (
    <li className={`space-y-1 rounded-2xl border bg-white px-3.5 py-3 text-sm ${expired ? "border-[#f3d3ca]" : "border-[#f0e6d8]"}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="font-semibold text-charcoal">
          {linkName ? (
            <Link to={batch.itemId} className="hover:text-brand-700 hover:underline">
              {batch.itemName}
            </Link>
          ) : (
            formatMenuDate(batch.receivedOn, "short")
          )}
          {` · ${amountText(batch.quantity, batch.unit)}`}
        </span>
        {expired ? (
          <Pill tone="due">{`Expired ${formatMenuDate(batch.expiresOn, "short")}`}</Pill>
        ) : (
          <Pill tone={batch.state === "EXPIRING" ? "amber" : "stone"}>{`Expires ${formatMenuDate(batch.expiresOn, "short")}`}</Pill>
        )}
      </div>
      <p className="text-xs text-[#5b524a]">
        {linkName ? `Received ${formatMenuDate(batch.receivedOn, "short")} · ` : ""}
        {amountText(batch.inStock, batch.unit)} in stock now
      </p>
      <div className="flex gap-2 pt-1">
        <Button size="xs" aria-label={`Mark ${batch.itemName} batch used`} onClick={() => (used.reset(), setConfirmingUsed(true))}>
          Used up
        </Button>
        <Button size="xs" aria-label={`Discard ${batch.itemName} batch`} onClick={() => setDiscarding(!discarding)}>
          Discard…
        </Button>
      </div>
      {discarding ? (
        <div className="mt-2 space-y-2 rounded-xl border border-[#f0e6d8] bg-cream p-3">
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
          <p className="text-xs text-[#5b524a]">This records wastage and takes it off the stock ({amountText(batch.inStock, batch.unit)} in stock now).</p>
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
