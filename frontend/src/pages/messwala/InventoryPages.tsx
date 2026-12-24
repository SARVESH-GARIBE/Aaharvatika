import { parseQuantity, PERMISSIONS, type InventoryItemView, type StockMovementView } from "@aaharvatika/shared";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ArrowLeftIcon, BoxIcon, ClipboardCheckIcon, ClockIcon, PlusIcon, WarningIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { BillingHeader, FilterTile, Pill, SearchPill, Segmented, TileRow } from "../../features/billing/look";
import { formatPaise } from "../../features/billing/money";
import { ExpiryBatches } from "../../features/inventory/ExpiryBatches";
import { amountText, IngredientDialog, milliText, MovementHistory, PickIngredientDialog, RecordStockDialog, StockBar, StockStatus, unitLabel } from "../../features/inventory/InventoryParts";
import { useBatches, useInventory, useStockMovements, useUpdateInventoryItem } from "../../features/inventory/inventory.queries";
import { formatMenuDate, shiftDate } from "../../features/menu-days/day-state";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/** Messwala only; works while the mess is still PENDING (stock can be set up early); a suspended mess refuses. */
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

type Dialog = { kind: "add" } | { kind: "pick" } | { kind: "edit"; item: InventoryItemView } | { kind: "record"; item: InventoryItemView } | null;
type Tile = "all" | "low" | "expiring" | "untouched";
type Sort = "low" | "name" | "recent";

/** Days without any stock change after which an ingredient is worth counting. */
const UNTOUCHED_DAYS = 30;
const CHIP_TONES = ["bg-brand-50 text-brand-700", "bg-[#fdf6e9] text-[#8a5a12]", "bg-[#eef0f7] text-[#3b4a7a]", "bg-[#f3ece2] text-[#5b4636]"];
const chipTone = (id: string) => CHIP_TONES[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % CHIP_TONES.length]!;
/** Stock as a share of the low level, for "lowest first"; ingredients without a low level go last. */
const fullness = (i: InventoryItemView) => {
  const low = i.lowStockLevel ? parseQuantity(i.lowStockLevel) : null;
  return low ? (parseQuantity(i.balance) ?? 0) / low : Number.POSITIVE_INFINITY;
};
const lastChangeDay = (i: InventoryItemView) => i.lastMovementAt?.slice(0, 10) ?? null;

export function InventoryPage() {
  return <InventoryGate>{(messId) => <Inventory messId={messId} />}</InventoryGate>;
}

function Inventory({ messId }: { messId: string }) {
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [tile, setTile] = useState<Tile>("all");
  const [sort, setSort] = useState<Sort>("low");
  const list = useInventory(messId, archived);
  const batches = useBatches(messId);
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);

  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const soon = useMemo(() => (batches.data?.items ?? []).filter((b) => b.state !== "LATER"), [batches.data]);
  const soonItems = useMemo(() => new Set(soon.map((b) => b.itemId)), [soon]);
  const since = list.data ? shiftDate(list.data.businessDate, -UNTOUCHED_DAYS) : "";
  const untouched = (i: InventoryItemView) => !i.archived && (lastChangeDay(i) ?? "") < since;

  // The server sends the whole list, so the tiles, search and sort all work on it directly.
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const picked = items.filter((i) => {
      if (q && !i.name.toLowerCase().includes(q)) return false;
      if (tile === "low") return i.low;
      if (tile === "expiring") return soonItems.has(i.id);
      if (tile === "untouched") return untouched(i);
      return true;
    });
    const byName = (a: InventoryItemView, b: InventoryItemView) => a.name.localeCompare(b.name);
    if (sort === "name") return picked.sort(byName);
    if (sort === "recent") return picked.sort((a, b) => (b.lastMovementAt ?? "").localeCompare(a.lastMovementAt ?? "") || byName(a, b));
    return picked.sort((a, b) => fullness(a) - fullness(b) || byName(a, b));
  }, [items, search, tile, sort, soonItems, since]);
  const filtered = search.trim() !== "" || tile !== "all";
  const low = items.filter((i) => i.low && !i.archived);
  const expired = soon.filter((b) => b.state === "EXPIRED").length;
  const pick = (t: Tile) => setTile(tile === t && t !== "all" ? "all" : t);

  return (
    <div className="space-y-6">
      <BillingHeader
        title="Inventory"
        description="What is in the store, what to buy, and what to use before it spoils."
        actions={
          <>
            <Button onClick={() => setDialog({ kind: "pick" })} disabled={!list.data || items.every((i) => i.archived)}>
              Record stock
            </Button>
            <Button variant="primary" onClick={() => setDialog({ kind: "add" })}>
              <PlusIcon className="size-4" aria-hidden="true" />
              Add ingredient
            </Button>
          </>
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
          <TileRow label="Filter ingredients">
            <FilterTile label="All ingredients" value={items.length} hint="In the store today" icon={BoxIcon} tone="stone" picked={tile === "all"} onPick={() => pick("all")} />
            <FilterTile label="Running low" value={list.data.lowCount} hint="At or below their level" icon={WarningIcon} tone="brand" picked={tile === "low"} onPick={() => pick("low")} />
            <FilterTile
              label="Expiring in 7 days"
              value={batches.data ? soon.length : null}
              hint={expired ? `${expired} batch${expired === 1 ? "" : "es"} already expired` : "Batches to use first"}
              icon={ClockIcon}
              tone="amber"
              picked={tile === "expiring"}
              onPick={() => pick("expiring")}
            />
            <FilterTile
              label={`Not touched in ${UNTOUCHED_DAYS} days`}
              value={items.filter(untouched).length}
              hint="Worth a stock count"
              icon={ClipboardCheckIcon}
              tone="stone"
              picked={tile === "untouched"}
              onPick={() => pick("untouched")}
            />
          </TileRow>

          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(20rem,1fr)]">
            <section aria-labelledby="store-heading" className="min-w-0 space-y-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 id="store-heading" className="mr-auto font-display text-2xl font-semibold text-charcoal">
                  The store
                </h2>
                <Segmented
                  label="Sort"
                  value={sort}
                  onChange={setSort}
                  options={[
                    { value: "low", label: "Lowest first" },
                    { value: "name", label: "Name" },
                    { value: "recent", label: "Recently changed" },
                  ]}
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <SearchPill label="Search ingredients" value={search} onChange={setSearch} placeholder="Search ingredients" />
                <label className="inline-flex items-center gap-2 text-[0.8125rem] text-[#5b524a]">
                  <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="size-4 accent-brand-600" />
                  Show archived
                </label>
                {filtered && items.length > 0 ? (
                  <p role="status" className="text-[0.8125rem] text-[#6b6158]">
                    Showing {shown.length} of {items.length}
                  </p>
                ) : null}
              </div>
              {items.length === 0 ? (
                <EmptyState icon={<BoxIcon />} title="No ingredients yet" action={<Button onClick={() => setDialog({ kind: "add" })}>Add ingredient</Button>} />
              ) : shown.length === 0 ? (
                <EmptyState icon={<BoxIcon />} title="No ingredients match" action={<Button onClick={() => (setSearch(""), setTile("all"))}>Clear filters</Button>}>
                  {tile === "low" ? "Nothing is at or below its low-stock level." : tile === "all" ? "Check the spelling, or search for part of the name." : "Nothing here right now."}
                </EmptyState>
              ) : (
                <ul aria-label="Ingredients" className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                  {shown.map((item) => (
                    <IngredientCard
                      key={item.id}
                      item={item}
                      expiring={soonItems.has(item.id)}
                      untouched={untouched(item)}
                      onRecord={() => setDialog({ kind: "record", item })}
                    />
                  ))}
                </ul>
              )}
            </section>

            <aside className="min-w-0 space-y-4.5">
              <ToBuy items={low} onBought={(item) => setDialog({ kind: "record", item })} />
              <ExpiryBatches messId={messId} />
              <MovementHistory messId={messId} title="Recent movements" compact={6} today={list.data.businessDate} />
            </aside>
          </div>

          {dialog?.kind === "pick" ? (
            <PickIngredientDialog items={items.filter((i) => !i.archived)} onClose={close} onPick={(item) => setDialog({ kind: "record", item })} />
          ) : null}
          {dialog?.kind === "record" ? <RecordStockDialog messId={messId} item={dialog.item} businessDate={list.data.businessDate} onClose={close} /> : null}
        </>
      )}
      {dialog?.kind === "add" ? <IngredientDialog messId={messId} onClose={close} /> : null}
    </div>
  );
}

function IngredientCard({ item, expiring, untouched, onRecord }: { item: InventoryItemView; expiring: boolean; untouched: boolean; onRecord: () => void }) {
  const last = lastChangeDay(item);
  return (
    <li
      aria-label={item.name}
      className={`flex flex-col gap-2.5 rounded-[1.375rem] border bg-white p-4 ${item.low ? "border-[#f3d3ca] shadow-[inset_4px_0_0_var(--color-brand-600)]" : "border-[#efe6da]"} ${item.archived ? "opacity-70" : ""}`}
    >
      <span className="flex items-center gap-2.5">
        <span aria-hidden="true" className={`grid size-[2.125rem] shrink-0 place-items-center rounded-[0.6875rem] font-display text-base font-semibold ${chipTone(item.id)}`}>
          {item.name.charAt(0).toUpperCase()}
        </span>
        <Link to={item.id} className="min-w-0 flex-1 text-[0.9375rem] leading-tight font-semibold text-charcoal hover:text-brand-700 hover:underline">
          {item.name}
        </Link>
      </span>
      <span className="flex items-baseline justify-between gap-2">
        <span className="font-display text-[1.75rem] leading-none font-semibold tabular-nums text-charcoal">
          {item.balance}
          <span className="font-sans text-[0.8125rem] font-medium text-[#6b6158]"> {unitLabel(item.unit)}</span>
        </span>
        {item.archived || item.low ? (
          <StockStatus item={item} />
        ) : expiring ? (
          <Pill tone="amber">Expiring</Pill>
        ) : untouched ? (
          <Pill tone="stone">Count it</Pill>
        ) : (
          <StockStatus item={item} />
        )}
      </span>
      <StockBar item={item} />
      <span className="flex justify-between gap-2 text-xs text-[#6b6158]">
        <span className={item.low ? "text-brand-700" : ""}>{item.lowStockLevel ? `Low at ${amountText(item.lowStockLevel, item.unit)}` : "No low level set"}</span>
        <span>{last ? `Changed ${formatMenuDate(last, "short")}` : "Never changed"}</span>
      </span>
      {item.archived ? null : (
        <button type="button" onClick={onRecord} aria-label={`Record stock for ${item.name}`} className="self-start text-xs font-semibold text-brand-700 hover:underline">
          Record stock →
        </button>
      )}
    </li>
  );
}

/** The low ingredients as a shopping list; "Bought it" opens Record stock (a purchase is its first choice). */
function ToBuy({ items, onBought }: { items: InventoryItemView[]; onBought: (item: InventoryItemView) => void }) {
  return (
    <section aria-labelledby="to-buy-heading" className="overflow-hidden rounded-3xl border border-[#efe6da] bg-white">
      <div className="flex items-center gap-2.5 border-b border-[#f3ece2] px-5 pt-[1.125rem] pb-3">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
          <WarningIcon className="size-[1.125rem]" />
        </span>
        <div>
          <h2 id="to-buy-heading" className="font-display text-xl font-semibold text-charcoal">
            To buy{items.length ? ` · ${items.length}` : ""}
          </h2>
          <p className="text-xs text-[#6b6158]">At or below the level you set</p>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="px-5 py-4 text-sm text-[#6b6158]">Nothing is running low.</p>
      ) : (
        <ul aria-label="To buy" className="divide-y divide-[#f3ece2]">
          {items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 px-5 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-charcoal">{i.name}</span>
                <span className="block text-xs text-brand-700">
                  {amountText(i.balance, i.unit)} left · low at {amountText(i.lowStockLevel ?? "0", i.unit)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => onBought(i)}
                aria-label={`Bought ${i.name}`}
                className="inline-flex min-h-8 items-center rounded-full border border-[#efc0b3] px-3 text-xs font-semibold text-brand-700 hover:bg-brand-50"
              >
                Bought it
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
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
    <Link to=".." relative="path" className="inline-flex items-center gap-1.5 text-[0.8125rem] font-semibold text-brand-700 hover:underline">
      <ArrowLeftIcon className="size-4" aria-hidden="true" />
      Back to Inventory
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
      <div className="flex flex-wrap items-end gap-2.5">
        <div className="mr-auto min-w-0">
          <p className="text-[0.8125rem] font-semibold text-brand-700">Ingredient · counted in {unitLabel(item.unit)}</p>
          <h1 className="mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-charcoal">{item.name}</h1>
        </div>
        {item.archived ? null : (
          <Button variant="primary" onClick={() => setDialog({ kind: "record", item })}>
            Record stock
          </Button>
        )}
        <Button onClick={() => setDialog({ kind: "edit", item })}>Edit</Button>
        <Button loading={archive.isPending} onClick={() => archive.mutate({ archived: !item.archived })}>
          {item.archived ? "Restore" : "Archive"}
        </Button>
      </div>
      {archive.isError ? <Alert tone="error">{describeError(archive.error).message}</Alert> : null}
      {item.archived ? <Alert tone="info">Archived: kept with its history, but no stock can be recorded until you restore it.</Alert> : null}

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(20rem,1fr)]">
        <div className="min-w-0 space-y-6">
          <StockNow messId={messId} item={item} businessDate={list.data.businessDate} />
          <MovementHistory messId={messId} itemId={item.id} today={list.data.businessDate} />
        </div>
        <aside className="min-w-0 space-y-6">
          <ExpiryBatches messId={messId} itemId={item.id} />
          <Details messId={messId} item={item} />
        </aside>
      </div>
      {dialog?.kind === "record" ? <RecordStockDialog messId={messId} item={item} businessDate={list.data.businessDate} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "edit" ? <IngredientDialog messId={messId} item={item} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

/** Sum of signed quantities (thousandths), as a positive amount. */
const total = (rows: StockMovementView[]) => Math.abs(rows.reduce((n, m) => n + (parseQuantity(m.quantity.replace(/^[+-]/, "")) ?? 0), 0));

/**
 * The stock card, and figures worked out from the history already loaded: they are shown only when the loaded history
 * reaches back far enough to be complete (no guessing from a partial page).
 */
function StockNow({ messId, item, businessDate }: { messId: string; item: InventoryItemView; businessDate: string }) {
  const history = useStockMovements(messId, item.id);
  const rows = history.data?.pages.flatMap((p) => p.items) ?? [];
  const reaches = (day: string) => history.isSuccess && (!history.hasNextPage || (rows.at(-1)?.occurredOn ?? "") < day);

  const weekStart = shiftDate(businessDate, -6);
  const usedThisWeek = total(rows.filter((m) => m.kind === "USAGE" && m.occurredOn >= weekStart));
  const perDay = usedThisWeek / 7;
  const balance = parseQuantity(item.balance) ?? 0;
  const lasts = reaches(weekStart) && perDay > 0 ? Math.floor(balance / perDay) : null;

  const monthStart = `${businessDate.slice(0, 7)}-01`;
  const month = rows.filter((m) => m.occurredOn >= monthStart);
  const monthName = new Date(`${monthStart}T00:00:00Z`).toLocaleString("en-IN", { month: "long", timeZone: "UTC" });
  const bought = month.filter((m) => m.kind === "PURCHASE" || m.kind === "STOCK_IN");
  const spent = bought.reduce((n, m) => n + (m.costPaise ?? 0), 0);
  const stats = reaches(monthStart)
    ? [
        { label: `In, ${monthName}`, value: `+${milliText(total(bought))}`, hint: spent ? `${bought.length} time${bought.length === 1 ? "" : "s"} · ${formatPaise(spent)}` : `${bought.length} time${bought.length === 1 ? "" : "s"}`, tone: "text-[#3b4a7a]" },
        { label: `Used, ${monthName}`, value: `−${milliText(total(month.filter((m) => m.kind === "USAGE")))}`, hint: "Taken out for cooking", tone: "text-charcoal" },
        { label: `Wasted, ${monthName}`, value: `−${milliText(total(month.filter((m) => m.kind === "WASTAGE")))}`, hint: "Spoiled or thrown away", tone: "text-brand-700" },
      ]
    : [];

  return (
    <>
      <section aria-label="Stock now" className="space-y-4 rounded-[1.75rem] border border-[#efe6da] bg-white px-6 py-6">
        <div className="flex flex-wrap items-end gap-x-7 gap-y-3">
          <div>
            <p className="text-[0.8125rem] font-semibold text-[#5b524a]">In stock now</p>
            <p className="mt-1 font-display text-[3.5rem] leading-none font-semibold text-charcoal">
              {item.balance}
              <span className="text-2xl text-[#6b6158]"> {unitLabel(item.unit)}</span>
            </p>
          </div>
          <div className="pb-1.5">
            <p className="text-[0.8125rem] text-[#6b6158]">Low at</p>
            <p className="mt-0.5 text-lg font-semibold text-charcoal">{item.lowStockLevel ? amountText(item.lowStockLevel, item.unit) : "Not set"}</p>
          </div>
          {lasts !== null ? (
            <div className="pb-1.5">
              <p className="text-[0.8125rem] text-[#6b6158]">Lasts about</p>
              <p className="mt-0.5 text-lg font-semibold text-charcoal">{lasts === 1 ? "1 day" : `${lasts} days`}</p>
            </div>
          ) : null}
          <span className="mb-2 ml-auto">
            <StockStatus item={item} />
          </span>
        </div>
        <StockBar item={item} size="lg" />
        {lasts !== null ? (
          <p className="rounded-2xl bg-cream px-3.5 py-2.5 text-[0.8125rem] text-[#5b524a]">
            "Lasts about" is an estimate from the last 7 days of use ({amountText(milliText(perDay), item.unit)} a day).
          </p>
        ) : null}
      </section>
      {stats.length ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {stats.map((s) => (
            <div key={s.label} className="rounded-[1.375rem] border border-[#efe6da] bg-white px-4 py-3.5">
              <p className="text-xs font-semibold text-[#5b524a]">{s.label}</p>
              <p className={`mt-1.5 font-display text-[1.625rem] leading-none font-semibold ${s.tone}`}>
                {s.value}
                <span className="font-sans text-[0.8125rem] font-medium text-[#6b6158]"> {unitLabel(item.unit)}</span>
              </p>
              <p className="mt-1 text-xs text-[#6b6158]">{s.hint}</p>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function Details({ messId, item }: { messId: string; item: InventoryItemView }) {
  const history = useStockMovements(messId, item.id);
  const rows = history.data?.pages.flatMap((p) => p.items) ?? [];
  const bought = rows.find((m) => m.kind === "PURCHASE");
  const counted = rows.find((m) => m.kind === "ADJUSTMENT");
  const last = lastChangeDay(item);
  const facts: Array<[string, string]> = [
    ["Unit", unitLabel(item.unit)],
    ["Low at", item.lowStockLevel ? amountText(item.lowStockLevel, item.unit) : "Not set"],
    ["Last change", last ? formatMenuDate(last, "short") : "Never"],
  ];
  if (bought) facts.push(["Last bought", [formatMenuDate(bought.occurredOn, "short"), bought.costPaise !== null ? formatPaise(bought.costPaise) : null, bought.supplier].filter(Boolean).join(" · ")]);
  if (counted) facts.push(["Last counted", [formatMenuDate(counted.occurredOn, "short"), counted.recordedBy].filter(Boolean).join(" · ")]);
  return (
    <section aria-labelledby="details-heading" className="rounded-3xl border border-[#efe6da] bg-white px-5 py-[1.125rem]">
      <h2 id="details-heading" className="mb-3 font-display text-xl font-semibold text-charcoal">
        Details
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-[0.8125rem]">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-[#6b6158]">{k}</dt>
            <dd className="font-semibold text-charcoal">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
