import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_PAYMENT_LABELS,
  STOCK_UNIT_LABELS,
  type ExpenseCategory,
  type ExpenseDetailView,
  type ExpenseLineView,
  type ReceiptScanResponse,
} from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { formatPaise } from "../../features/billing/money";
import { ExpenseFilters } from "../../features/expenses/ExpenseFilters";
import { emptyValues, ExpenseForm, valuesFromDraft, valuesFromExpense, type ExpensePayload } from "../../features/expenses/ExpenseForm";
import {
  createExpense,
  expenseKey,
  getExpense,
  getExpenseSummary,
  listExpenses,
  receiptImageUrl,
  scanReceipt,
  stockExpenseLine,
  updateExpense,
  voidExpense,
} from "../../features/expenses/expenses.api";
import { photoProblem, prepareReceipt } from "../../features/expenses/receipt-image";
import { useInventory } from "../../features/inventory/inventory.queries";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const GROCERY: ExpenseCategory[] = ["GROCERY", "VEGETABLES", "DAIRY"];

function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="space-y-2">
      <Alert tone="error">{describeError(error).message}</Alert>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

/** Expense history with filters, the month's summary, and adding by hand or from a receipt photo. */
export function ExpensesPage() {
  const { membership } = useMess();
  const messId = membership.messId;
  const base = `/m/${encodeURIComponent(messId)}/expenses`;
  const client = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filters = { from: params.get("from") || undefined, to: params.get("to") || undefined, category: (params.get("category") || undefined) as ExpenseCategory | undefined, vendor: params.get("vendor") || undefined };
  const setFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const filtersOn = Boolean(filters.from || filters.to || filters.category || filters.vendor);
  const clearFilters = () => setParams(new URLSearchParams(), { replace: true });
  const [month, setMonth] = useState("");
  const [adding, setAdding] = useState<{ scan: ReceiptScanResponse | null; n: number; fill: number } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  // A chosen picture is shown first; nothing is read until the person confirms it (retake or replace costs nothing).
  const [picked, setPicked] = useState<{ file: File; url: string } | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const choose = (photo: File | undefined) => {
    if (!photo) return;
    const problem = photoProblem(photo);
    setPickError(problem);
    scan.reset();
    setPicked((old) => {
      if (old) URL.revokeObjectURL(old.url);
      return problem ? null : { file: photo, url: URL.createObjectURL(photo) };
    });
  };
  const discard = () => setPicked((old) => (old && URL.revokeObjectURL(old.url), null));

  const list = useQuery({ queryKey: [...expenseKey(messId), "list", filters], queryFn: ({ signal }) => listExpenses(messId, filters, signal) });
  const summary = useQuery({ queryKey: [...expenseKey(messId), "summary", month], queryFn: ({ signal }) => getExpenseSummary(messId, month || undefined, signal) });
  const scan = useMutation({
    mutationFn: async (photo: File) => scanReceipt(messId, await prepareReceipt(photo)),
    onSuccess: (result) => (discard(), save.reset(), setAdding((a) => (a ? { ...a, scan: result, fill: a.fill + 1 } : { scan: result, n: 1, fill: 0 }))),
  });
  const save = useMutation({
    mutationFn: (payload: ExpensePayload) => createExpense(messId, { ...payload, receiptId: adding?.scan?.receiptId ?? null }),
    onSuccess: (created) => {
      void client.invalidateQueries({ queryKey: expenseKey(messId) });
      void navigate(`${base}/${created.id}`);
    },
  });

  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader
        title="Expenses"
        actions={
          <>
            <Button onClick={() => camera.current?.click()} loading={scan.isPending}>
              {scan.isPending ? "Reading receipt…" : "Take a photo"}
            </Button>
            <Button variant="secondary" onClick={() => file.current?.click()} disabled={scan.isPending}>
              Upload a receipt
            </Button>
            <Button variant="primary" onClick={() => (save.reset(), scan.reset(), setAdding((a) => a ?? { scan: null, n: 1, fill: 0 }))}>
              Add expense
            </Button>
          </>
        }
      />
      {/* On a phone this offers the camera as well as the gallery. */}
      <input
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        aria-label="Receipt photo"
        className="sr-only"
        onChange={(e) => {
          const photo = e.target.files?.[0];
          e.target.value = "";
          choose(photo);
        }}
      />
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="Take a photo of the receipt"
        className="sr-only"
        onChange={(e) => {
          const photo = e.target.files?.[0];
          e.target.value = "";
          choose(photo);
        }}
      />
      {pickError ? <Alert tone="error">{pickError}</Alert> : null}
      {picked ? (
        <section aria-label="Receipt preview" className={`${cardClass} space-y-3 p-4`}>
          <h2 className="text-base font-semibold">Is the whole receipt in the picture?</h2>
          <img src={picked.url} alt="Chosen receipt" className="max-h-80 rounded-xl border border-line object-contain" />
          <p className="text-sm text-slate-600">The picture is straightened and brightened for you. You do not need to edit it. Make sure every line is inside the frame.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" loading={scan.isPending} onClick={() => scan.mutate(picked.file)}>
              {scan.isPending ? "Reading receipt…" : "Read this receipt"}
            </Button>
            <Button variant="secondary" disabled={scan.isPending} onClick={() => camera.current?.click()}>
              Retake
            </Button>
            <Button variant="secondary" disabled={scan.isPending} onClick={() => file.current?.click()}>
              Choose another
            </Button>
            <Button variant="secondary" disabled={scan.isPending} onClick={discard}>
              Cancel
            </Button>
          </div>
        </section>
      ) : null}
      {scan.isError ? <Alert tone="error">{describeError(scan.error).message}</Alert> : null}

      {adding ? (
        <section aria-label="New expense" className={`${cardClass} space-y-4 p-4 sm:p-5`}>
          <h2 className="text-base font-semibold">{adding.scan ? "Check what was read, then save" : "New expense"}</h2>
          {adding.scan ? (
            <>
              <Alert tone={adding.scan.status === "FAILED" ? "error" : adding.scan.status === "OK" && !adding.scan.warnings.length ? "info" : "warning"} title={adding.scan.status === "FAILED" ? "This bill could not be read" : "Nothing is saved yet"}>
                {adding.scan.warnings.join(" ") || "Compare each value with the photo."}
              </Alert>
              <Button size="sm" loading={scan.isPending} onClick={() => camera.current?.click()}>
                Retake photo
              </Button>
              {adding.scan.duplicateExpenseId ? (
                <Alert tone="warning">
                  This photo was already saved.{" "}
                  <Link className={linkClass} to={`${base}/${adding.scan.duplicateExpenseId}`}>
                    See that expense
                  </Link>
                </Alert>
              ) : null}
              <img src={receiptImageUrl(messId, adding.scan.receiptId)} alt="Uploaded receipt" className="max-h-72 rounded-xl border border-line object-contain" />
            </>
          ) : null}
          <ExpenseForm
            key={adding.n}
            initial={adding.scan && adding.fill === 0 ? valuesFromDraft(adding.scan.draft, today()) : emptyValues(today())}
            scan={adding.scan ? { id: adding.fill, values: valuesFromDraft(adding.scan.draft, today()), flags: adding.scan.fields ?? {} } : null}
            saving={save.isPending}
            error={save.error}
            submitLabel="Save expense"
            onSubmit={save.mutate}
            onCancel={() => setAdding(null)}
          />
        </section>
      ) : null}

      <section aria-label="Monthly summary" className={`${cardClass} space-y-3 p-4 sm:p-5`}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-sm text-slate-500">Spent in {summary.data?.month ?? "this month"}</h2>
            <p className="font-mono text-2xl font-semibold tabular-nums">{summary.data ? formatPaise(summary.data.totalPaise) : "…"}</p>
          </div>
          <div>
            <label htmlFor="summary-month" className={labelClass}>
              Month
            </label>
            <DateInput id="summary-month" type="month" className={inputClass} value={month || summary.data?.month || ""} onChange={(e) => setMonth(e.target.value)} />
          </div>
        </div>
        {summary.isError ? <Failure error={summary.error} retry={() => void summary.refetch()} /> : null}
        <ul className="flex flex-wrap gap-2 text-sm">
          {summary.data?.byCategory.map((c) => (
            <li key={c.category} className="rounded-full bg-brand-50 px-3 py-1 text-brand-700">
              {EXPENSE_CATEGORY_LABELS[c.category]} · {formatPaise(c.totalPaise)}
            </li>
          ))}
        </ul>
        {summary.data?.foreign.length ? (
          <p className="text-sm text-slate-600">Also spent, not converted to rupees: {summary.data.foreign.map((f) => formatPaise(f.totalPaise, f.currency)).join(", ")}</p>
        ) : null}
      </section>

      <section aria-label="History" className="space-y-3">
        <ExpenseFilters values={filters} onChange={(name, value) => setFilter(name, value)} onClear={clearFilters} />
        {list.isPending ? (
          <ListSkeleton label="Loading expenses…" rows={3} />
        ) : list.isError ? (
          <Failure error={list.error} retry={() => void list.refetch()} />
        ) : list.data.items.length === 0 ? (
          filtersOn ? (
          <EmptyState title="No expenses match these filters">Try a wider date range or another category, or use Clear filters above.</EmptyState>
        ) : (
          <EmptyState title="No expenses">Add one by hand, or scan a receipt.</EmptyState>
        )
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Total listed: {formatPaise(list.data.totalPaise)}
              {list.data.foreign.map((f) => ` + ${formatPaise(f.totalPaise, f.currency)}`).join("")}
              {list.data.truncated ? " (newest 200 shown)" : ""}
            </p>
            <ul aria-label="Expenses" className={`${cardClass} divide-y divide-line`}>
              {list.data.items.map((e) => (
                <li key={e.id}>
                  <Link to={`${base}/${e.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-brand-50">
                    <span className="min-w-0">
                      <span className={`block truncate font-medium ${e.voided ? "text-slate-500 line-through" : "text-charcoal"}`}>{e.vendor}</span>
                      <span className="block text-xs text-slate-500">
                        {formatMenuDate(e.spentOn)} · {EXPENSE_CATEGORY_LABELS[e.category]} · {EXPENSE_PAYMENT_LABELS[e.paymentMethod]}
                        {e.hasReceipt ? " · Receipt" : ""}
                        {e.voided ? " · Voided" : ""}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono tabular-nums">{formatPaise(e.totalPaise, e.currency)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

/** One expense: its items (each grocery item can go to inventory once), receipt, corrections and history. */
export function ExpenseDetailPage() {
  const { membership } = useMess();
  const messId = membership.messId;
  const { expenseId = "" } = useParams();
  const base = `/m/${encodeURIComponent(messId)}/expenses`;
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const query = useQuery({ queryKey: [...expenseKey(messId), "one", expenseId], queryFn: ({ signal }) => getExpense(messId, expenseId, signal) });
  const saved = (next: ExpenseDetailView) => {
    client.setQueryData([...expenseKey(messId), "one", expenseId], next);
    void client.invalidateQueries({ queryKey: expenseKey(messId) });
    setEditing(false);
    setVoiding(false);
  };
  const update = useMutation({ mutationFn: (p: ExpensePayload) => updateExpense(messId, expenseId, { ...p, expectedVersion: query.data!.version }), onSuccess: saved });
  const cancel = useMutation({ mutationFn: () => voidExpense(messId, expenseId, reason.trim()), onSuccess: saved });

  if (query.isPending) return <ListSkeleton label="Loading the expense…" rows={3} />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const e = query.data;

  return (
    <div className="max-w-3xl space-y-5">
      <Link to={base} className={linkClass}>
        Back to Expenses
      </Link>
      <PageHeader
        title={e.vendor}
        description={`${formatMenuDate(e.spentOn)} · ${EXPENSE_CATEGORY_LABELS[e.category]} · ${EXPENSE_PAYMENT_LABELS[e.paymentMethod]}`}
        actions={
          e.voided || editing ? null : (
            <>
              <Button onClick={() => (update.reset(), setEditing(true))}>Correct</Button>
              <Button variant="danger" onClick={() => setVoiding(!voiding)}>
                Void
              </Button>
            </>
          )
        }
      />
      {e.voided ? <Alert tone="warning" title="Voided">{e.voidReason}</Alert> : null}
      {voiding ? (
        <div className={`${cardClass} space-y-3 p-4`}>
          <label className={labelClass}>
            Why is this expense void?
            <input className={inputClass} value={reason} onChange={(ev) => setReason(ev.target.value)} />
          </label>
          <p className="text-xs text-slate-600">It stays in the history but no longer counts. Stock already added is not removed; correct that in Inventory.</p>
          {cancel.isError ? <Alert tone="error">{describeError(cancel.error).message}</Alert> : null}
          <Button variant="danger" loading={cancel.isPending} disabled={reason.trim().length < 3} onClick={() => cancel.mutate()}>
            Void expense
          </Button>
        </div>
      ) : null}

      {editing ? (
        <section aria-label="Correct expense" className={`${cardClass} p-4 sm:p-5`}>
          <ExpenseForm initial={valuesFromExpense(e)} saving={update.isPending} error={update.error} submitLabel="Save correction" onSubmit={update.mutate} onCancel={() => setEditing(false)} />
        </section>
      ) : (
        <section aria-label="Details" className={`${cardClass} space-y-3 p-4 sm:p-5`}>
          <p className="font-mono text-2xl font-semibold tabular-nums">{formatPaise(e.totalPaise, e.currency)}</p>
          {e.taxPaise ? <p className="text-sm text-slate-600">Includes tax of {formatPaise(e.taxPaise, e.currency)}</p> : null}
          {e.invoiceNumber ? <p className="text-sm break-words text-slate-600">Invoice number: {e.invoiceNumber}</p> : null}
          {e.gstin ? <p className="text-sm text-slate-600">GSTIN: {e.gstin}</p> : null}
          {e.notes ? <p className="text-sm break-words">{e.notes}</p> : null}
          {e.lines.length ? (
            <ul aria-label="Items" className="divide-y divide-line border-t border-line">
              {e.lines.map((l) => (
                <Line key={l.id} line={l} expense={e} messId={messId} onStocked={saved} />
              ))}
            </ul>
          ) : null}
        </section>
      )}

      {e.receiptId ? (
        <section aria-label="Receipt" className={`${cardClass} p-4`}>
          <img src={receiptImageUrl(messId, e.receiptId)} alt="Receipt" className="max-h-[32rem] w-full object-contain" />
        </section>
      ) : null}

      <section aria-label="Change history" className={`${cardClass} p-4 sm:p-5`}>
        <h2 className="mb-2 text-base font-semibold">Change history</h2>
        <ol className="space-y-2 text-sm">
          {e.history.map((h) => (
            <li key={`${h.version}-${h.action}`}>
              <p className="text-xs text-slate-500">
                {new Date(h.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} · {h.by}
              </p>
              {h.changes.length ? h.changes.map((c) => <p key={c} className="break-words">{c}</p>) : <p>Saved with no changes</p>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Line({ line, expense, messId, onStocked }: { line: ExpenseLineView; expense: ExpenseDetailView; messId: string; onStocked: (e: ExpenseDetailView) => void }) {
  const [open, setOpen] = useState(false);
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState(line.quantity ?? "");
  const [expiresOn, setExpiresOn] = useState("");
  const [confirmRepeat, setConfirmRepeat] = useState(false);
  const id = useId();
  const inventory = useInventory(messId, false, open);
  const stock = useMutation({ mutationFn: () => stockExpenseLine(messId, expense.id, line.id, { itemId, quantity: quantity.trim(), ...(expiresOn ? { expiresOn } : {}), ...(confirmRepeat ? { confirmRepeat } : {}) }), onSuccess: onStocked });
  const unit = inventory.data?.items.find((i) => i.id === itemId)?.unit;
  const canStock = !expense.voided && !line.stock && GROCERY.includes(expense.category);

  return (
    <li className="space-y-2 py-2 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 break-words">
          {line.name}
          {line.quantity ? <span className="text-slate-500"> × {line.quantity}</span> : null}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="font-mono tabular-nums">{formatPaise(line.amountPaise, expense.currency)}</span>
          {canStock ? (
            <Button size="xs" aria-label={`Add ${line.name} to inventory`} onClick={() => setOpen(!open)}>
              Add to stock
            </Button>
          ) : null}
        </span>
      </div>
      {line.stock ? (
        <p className="text-xs text-success-900">
          In inventory: {line.stock.quantity} {STOCK_UNIT_LABELS[line.stock.unit as keyof typeof STOCK_UNIT_LABELS]} of {line.stock.itemName}
        </p>
      ) : null}
      {open && canStock ? (
        <div className="space-y-2 rounded-xl border border-line bg-canvas p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label htmlFor={`${id}-item`} className={labelClass}>
              Ingredient
              <select id={`${id}-item`} className={inputClass} value={itemId} onChange={(e) => setItemId(e.target.value)}>
                <option value="">Choose…</option>
                {inventory.data?.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={`${id}-qty`} className={labelClass}>
              Quantity{unit ? ` in ${STOCK_UNIT_LABELS[unit]}` : ""}
              <input id={`${id}-qty`} inputMode="decimal" className={inputClass} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </label>
          </div>
          <label className={labelClass}>
            Expiry date (optional)
            <input type="date" className={inputClass} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          </label>
          {confirmRepeat || (stock.error instanceof ApiError && stock.error.code === "STOCKED_BEFORE_VOID") ? (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={confirmRepeat} onChange={(e) => setConfirmRepeat(e.target.checked)} />
              This is new stock: add it again.
            </label>
          ) : null}
          <p className="text-xs text-slate-600">
            If you already entered this purchase in Inventory, do not add it again.{" "}
            <Link to={`/m/${encodeURIComponent(messId)}/inventory`} className={linkClass}>
              New ingredient
            </Link>
          </p>
          {inventory.isError ? <Alert tone="error">{describeError(inventory.error).message}</Alert> : null}
          {stock.isError ? <Alert tone="error">{describeError(stock.error).message}</Alert> : null}
          <Button size="sm" variant="primary" loading={stock.isPending} disabled={!itemId || !/^\d+(\.\d{1,3})?$/.test(quantity.trim())} onClick={() => stock.mutate()}>
            Add purchase to inventory
          </Button>
        </div>
      ) : null}
    </li>
  );
}
