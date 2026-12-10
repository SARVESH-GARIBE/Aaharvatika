import { PERMISSIONS, type InventoryItemView } from "@aaharvatika/shared";
import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { BoxIcon } from "../../components/ui/icons";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { linkClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { amountText, IngredientDialog, MovementHistory, RecordStockDialog, StockStatus, unitLabel } from "../../features/inventory/InventoryParts";
import { useInventory, useUpdateInventoryItem } from "../../features/inventory/inventory.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** Messwala only; works while the mess awaits approval (stock can be set up early); a suspended mess refuses. */
function InventoryGate({ children }: { children: (messId: string) => ReactNode }) {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.INVENTORY_MANAGE)) return <Alert tone="info" title="Inventory">Your role cannot manage inventory.</Alert>;
  if (membership.messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Inventory cannot be used while a mess is suspended.
      </Alert>
    );
  }
  return <>{children(membership.messId)}</>;
}

type Dialog = { kind: "add" } | { kind: "edit"; item: InventoryItemView } | { kind: "record"; item: InventoryItemView } | null;

export function InventoryPage() {
  return <InventoryGate>{(messId) => <Inventory messId={messId} />}</InventoryGate>;
}

function Inventory({ messId }: { messId: string }) {
  const [archived, setArchived] = useState(false);
  const list = useInventory(messId, archived);
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        description="Ingredients in stock, what was bought, used and wasted. Stock changes only when you record it."
        actions={
          <Button variant="primary" onClick={() => setDialog({ kind: "add" })}>
            Add ingredient
          </Button>
        }
      />
      {list.isPending ? (
        <ListSkeleton label="Loading inventory" />
      ) : list.isError ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load inventory">
            {describeError(list.error).message}
          </Alert>
          <Button onClick={() => void list.refetch()}>Try again</Button>
        </div>
      ) : (
        <>
          {list.data.lowCount > 0 ? (
            <Alert tone="warning" title="Low stock">
              {list.data.lowCount === 1 ? "1 ingredient is" : `${list.data.lowCount} ingredients are`} at or below the low-stock level:{" "}
              {list.data.items.filter((i) => i.low).map((i) => i.name).join(", ")}.
            </Alert>
          ) : null}
          <label className="inline-flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="size-4 accent-brand-600" />
            Show archived ingredients
          </label>
          {list.data.items.length === 0 ? (
            <EmptyState icon={<BoxIcon />} title="No ingredients yet" action={<Button onClick={() => setDialog({ kind: "add" })}>Add ingredient</Button>}>
              Add the ingredients you keep in stock, then record purchases, usage and wastage.
            </EmptyState>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-line bg-white">
              <table aria-label="Ingredients" className="w-full min-w-[36rem] text-left text-sm">
                <thead className="border-b border-line bg-canvas text-xs uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">Ingredient</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">In stock</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Low at</th>
                    <th scope="col" className="px-3 py-2 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.data.items.map((item) => (
                    <tr key={item.id} className={item.low ? "bg-warning-50/50" : ""}>
                      <td className="px-3 py-2">
                        <Link to={item.id} className={`${linkClass} font-medium`}>
                          {item.name}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{amountText(item.balance, item.unit)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-slate-600">{item.lowStockLevel ? amountText(item.lowStockLevel, item.unit) : "—"}</td>
                      <td className="px-3 py-2"><StockStatus item={item} /></td>
                      <td className="px-3 py-2 text-right">
                        {item.archived ? null : (
                          <Button size="sm" onClick={() => setDialog({ kind: "record", item })} aria-label={`Record stock for ${item.name}`}>
                            Record stock
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <MovementHistory messId={messId} title="Recent stock movements" />
          {dialog?.kind === "record" ? <RecordStockDialog messId={messId} item={dialog.item} businessDate={list.data.businessDate} onClose={close} /> : null}
        </>
      )}
      {dialog?.kind === "add" ? <IngredientDialog messId={messId} onClose={close} /> : null}
    </div>
  );
}

export function InventoryItemPage() {
  return <InventoryGate>{(messId) => <Ingredient messId={messId} />}</InventoryGate>;
}

function Ingredient({ messId }: { messId: string }) {
  const { itemId = "" } = useParams();
  // The full list (archived included) gives this ingredient and the mess's business date in one read.
  const list = useInventory(messId, true);
  const archive = useUpdateInventoryItem(messId, itemId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const item = list.data?.items.find((i) => i.id === itemId);
  const back = (
    <Link to=".." relative="path" className={linkClass}>
      ← Inventory
    </Link>
  );

  if (list.isPending) return <ListSkeleton label="Loading ingredient" />;
  if (list.isError) return <Alert tone="error" title="Could not load the ingredient">{describeError(list.error).message}</Alert>;
  if (!item) {
    return (
      <div className="space-y-4">
        {back}
        <Alert tone="info" title="Ingredient not found">It may belong to another mess, or the link is wrong.</Alert>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {back}
      <PageHeader
        title={item.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>
              In stock: <span className="font-semibold text-charcoal">{amountText(item.balance, item.unit)}</span>
              {item.lowStockLevel ? ` · low at ${amountText(item.lowStockLevel, item.unit)}` : ` · counted in ${unitLabel(item.unit)}`}
            </span>
            <StockStatus item={item} />
          </span>
        }
        actions={
          <>
            {item.archived ? null : (
              <Button variant="primary" onClick={() => setDialog({ kind: "record", item })}>
                Record stock
              </Button>
            )}
            <Button onClick={() => setDialog({ kind: "edit", item })}>Edit</Button>
            <Button loading={archive.isPending} onClick={() => archive.mutate({ archived: !item.archived })}>
              {item.archived ? "Restore" : "Archive"}
            </Button>
          </>
        }
      />
      {archive.isError ? <Alert tone="error">{describeError(archive.error).message}</Alert> : null}
      {item.archived ? <Alert tone="info">Archived: kept with its history, but no stock can be recorded until you restore it.</Alert> : null}
      <MovementHistory messId={messId} itemId={item.id} />
      {dialog?.kind === "record" ? <RecordStockDialog messId={messId} item={item} businessDate={list.data.businessDate} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "edit" ? <IngredientDialog messId={messId} item={item} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
