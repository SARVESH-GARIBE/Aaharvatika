import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_PAYMENT_LABELS,
  STOCK_UNIT_LABELS,
  type ExpenseCategory,
  type ExpenseDetailView,
  type ExpenseLineView,
  type ExpenseListResponse,
  type ExpenseSummaryResponse,
  type ReceiptScanResponse,
} from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useId, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { CheckIcon, ChevronRightIcon, PlusIcon, ScanIcon } from "../../components/ui/icons";
import { BillingHeader, Pill } from "../../features/billing/look";
import { CATEGORY_LOOK, CategoryIcon, daysInMonth, monthName, shiftMonth } from "../../features/expenses/expense-look";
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
import { prepareReceipt } from "../../features/expenses/receipt-image";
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
  const setFilter = useCallback(
    (name: string, value: string) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value) next.set(name, value);
          else next.delete(name);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const filtersOn = Boolean(filters.from || filters.to || filters.category || filters.vendor);
  const clearFilters = () => setParams(new URLSearchParams(), { replace: true });
  const thisMonth = today().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [adding, setAdding] = useState<{ scan: ReceiptScanResponse | null; n: number; fill: number } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  // The month's figures first, the filtered history last.
  const summary = useQuery({ queryKey: [...expenseKey(messId), "summary", month], queryFn: ({ signal }) => getExpenseSummary(messId, month, signal) });
  const previous = useQuery({ queryKey: [...expenseKey(messId), "summary", shiftMonth(month, -1)], queryFn: ({ signal }) => getExpenseSummary(messId, shiftMonth(month, -1), signal) });
  const monthList = useQuery({
    queryKey: [...expenseKey(messId), "month", month],
    queryFn: ({ signal }) => listExpenses(messId, { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, "0")}` }, signal),
  });
  const list = useQuery({ queryKey: [...expenseKey(messId), "list", filters], queryFn: ({ signal }) => listExpenses(messId, filters, signal) });
  const scan = useMutation({
    mutationFn: async (photo: File) => scanReceipt(messId, await prepareReceipt(photo)),
    onSuccess: (result) => (save.reset(), setAdding((a) => (a ? { ...a, scan: result, fill: a.fill + 1 } : { scan: result, n: 1, fill: 0 }))),
  });
  const save = useMutation({
    mutationFn: (payload: ExpensePayload) => createExpense(messId, { ...payload, receiptId: adding?.scan?.receiptId ?? null }),
    onSuccess: (created) => {
      void client.invalidateQueries({ queryKey: expenseKey(messId) });
      void navigate(`${base}/${created.id}`);
    },
  });

  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader
        title="Expenses"
        description="What the mess spends, bill by bill. Snap a receipt and it fills itself in."
        actions={
          <>
            <Button onClick={() => file.current?.click()} loading={scan.isPending}>
              {scan.isPending ? null : <ScanIcon className="size-[1.0625rem]" />}
              {scan.isPending ? "Reading receipt…" : "Scan receipt"}
            </Button>
            <Button variant="primary" onClick={() => (save.reset(), scan.reset(), setAdding((a) => a ?? { scan: null, n: 1, fill: 0 }))}>
              <PlusIcon className="size-[1.0625rem]" strokeWidth="2.2" />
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
          if (photo) scan.mutate(photo);
        }}
      />
      {scan.isError ? <Alert tone="error">{describeError(scan.error).message}</Alert> : null}

      {adding ? (
        <section aria-label="New expense" className="flex flex-wrap items-start gap-[1.375rem]">
          {adding.scan ? (
            <div className="flex w-full max-w-[26rem] min-w-0 flex-[1_1_20rem] flex-col gap-3.5 rounded-[1.75rem] bg-[#efe6da] p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold">Receipt photo</h2>
                <Pill tone={adding.scan.status === "OK" ? "leaf" : adding.scan.status === "FAILED" ? "due" : "amber"}>
                  {adding.scan.status === "OK" ? "Read clearly" : adding.scan.status === "FAILED" ? "Not read" : "Read with doubts"}
                </Pill>
              </div>
              <img src={receiptImageUrl(messId, adding.scan.receiptId)} alt="Uploaded receipt" className="max-h-[28rem] w-full rounded-xl bg-white object-contain shadow-[0_18px_40px_-22px_rgba(37,37,37,0.5)]" />
              <Button size="sm" className="self-start" loading={scan.isPending} onClick={() => file.current?.click()}>
                Try another photo
              </Button>
            </div>
          ) : null}
          <div className="min-w-0 flex-[2_1_32rem] space-y-4 rounded-[1.75rem] border border-[#efe6da] bg-white p-5 sm:p-6">
            <h2 className="font-display text-[1.375rem] font-semibold">{adding.scan ? "Check what was read, then save" : "New expense"}</h2>
            {adding.scan ? (
              <>
                <Alert tone={adding.scan.status === "FAILED" ? "error" : adding.scan.status === "OK" && !adding.scan.warnings.length ? "info" : "warning"} title={adding.scan.status === "FAILED" ? "This bill could not be read" : "Nothing is saved yet"}>
                  {adding.scan.warnings.join(" ") || "Compare each value with the photo."}
                </Alert>
                {adding.scan.duplicateExpenseId ? (
                  <Alert tone="warning">
                    This photo was already saved.{" "}
                    <Link className={linkClass} to={`${base}/${adding.scan.duplicateExpenseId}`}>
                      See that expense
                    </Link>
                  </Alert>
                ) : null}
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
          </div>
        </section>
      ) : null}

      <MonthOverview
        month={month}
        thisMonth={thisMonth}
        onMonth={setMonth}
        summary={summary}
        previous={previous.data ?? null}
        monthItems={monthList.data ?? null}
        category={filters.category}
        onCategory={(c) => setFilter("category", filters.category === c ? "" : c)}
      />

      <section aria-label="History" className="space-y-3.5">
        <ExpenseFilters values={filters} onChange={setFilter} onClear={clearFilters} />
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
            <p className="text-sm text-[#5b524a]">
              {list.data.items.length} {list.data.items.length === 1 ? "expense" : "expenses"} listed · {formatPaise(list.data.totalPaise)}
              {list.data.foreign.map((f) => ` + ${formatPaise(f.totalPaise, f.currency)}`).join("")}
              {list.data.truncated ? " (newest 200 shown)" : ""} · voided ones are not counted
            </p>
            <div className="overflow-hidden rounded-3xl border border-[#efe6da] bg-white">
              {byDay(list.data.items).map(([day, items]) => (
                <section key={day} aria-label={formatMenuDate(day)}>
                  <h3 className="flex justify-between gap-2 bg-cream px-5 py-2 font-display text-[0.9375rem] font-semibold text-brand-700">
                    <span>{day === today() ? `Today · ${formatMenuDate(day, "short")}` : formatMenuDate(day)}</span>
                    <span className="font-sans text-[0.8125rem] text-[#5b524a]">{formatPaise(items.filter((e) => !e.voided && e.currency === "INR").reduce((sum, e) => sum + e.totalPaise, 0))}</span>
                  </h3>
                  <ul aria-label="Expenses">
                    {items.map((e) => (
                      <li key={e.id} className="border-t border-[#f3ece2]">
                        <Link to={`${base}/${e.id}`} className="flex flex-wrap items-center gap-3 px-5 py-3.5 hover:bg-cream/60">
                          <CategoryIcon category={e.category} />
                          <span className="min-w-0 flex-[1_1_14rem]">
                            <span className={`block truncate font-semibold ${e.voided ? "text-[#6b6158] line-through" : "text-charcoal"}`}>{e.vendor}</span>
                            <span className="block truncate text-xs text-[#6b6158]">
                              {EXPENSE_CATEGORY_LABELS[e.category]}
                              {e.notes ? ` · ${e.notes}` : e.invoiceNumber ? ` · Bill ${e.invoiceNumber}` : ""}
                            </span>
                          </span>
                          <span className="flex flex-wrap gap-1.5">
                            {e.voided ? (
                              <Pill tone="stone">Voided</Pill>
                            ) : (
                              <>
                                <Pill tone={e.paymentMethod === "CREDIT" ? "amber" : "stone"}>{EXPENSE_PAYMENT_LABELS[e.paymentMethod]}</Pill>
                                {e.hasReceipt ? <Pill tone="leaf">Receipt</Pill> : null}
                              </>
                            )}
                          </span>
                          <span className={`min-w-24 text-right font-semibold tabular-nums ${e.voided ? "text-[#6b6158] line-through" : "text-charcoal"}`}>{formatPaise(e.totalPaise, e.currency)}</span>
                          <ChevronRightIcon className="size-4 text-[#9a8f84]" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function byDay<T extends { spentOn: string }>(items: T[]): Array<[string, T[]]> {
  const map = new Map<string, T[]>();
  for (const e of items) map.set(e.spentOn, [...(map.get(e.spentOn) ?? []), e]);
  return [...map.entries()];
}

const KITCHEN: ExpenseCategory[] = ["GROCERY", "VEGETABLES", "DAIRY"];

/** The month at a glance: what was spent, by week and by category, and four figures worked out from its expenses. */
function MonthOverview({
  month,
  thisMonth,
  onMonth,
  summary,
  previous,
  monthItems,
  category,
  onCategory,
}: {
  month: string;
  thisMonth: string;
  onMonth: (m: string) => void;
  summary: UseQueryResult<ExpenseSummaryResponse>;
  previous: ExpenseSummaryResponse | null;
  monthItems: ExpenseListResponse | null;
  category: ExpenseCategory | undefined;
  onCategory: (c: ExpenseCategory) => void;
}) {
  const s = summary.data;
  const current = month === thisMonth;
  const days = current ? Number(today().slice(8, 10)) : daysInMonth(month);
  const counted = (monthItems?.items ?? []).filter((e) => !e.voided && e.currency === "INR");
  const short = monthName(month).split(" ")[0] ?? "";
  const weeks: Array<{ label: string; paise: number }> = [];
  for (let start = 1; start <= days; start += 7) {
    const end = Math.min(start + 6, days);
    weeks.push({
      label: `${start}–${end} ${short.slice(0, 3)}`,
      paise: counted
        .filter((e) => {
          const d = Number(e.spentOn.slice(8, 10));
          return d >= start && d <= end;
        })
        .reduce((sum, e) => sum + e.totalPaise, 0),
    });
  }
  const topWeek = Math.max(1, ...weeks.map((w) => w.paise));
  const cats = [...(s?.byCategory ?? [])].sort((a, b) => b.totalPaise - a.totalPaise);
  const topCat = Math.max(1, ...cats.map((c) => c.totalPaise));
  const kitchen = cats.filter((c) => KITCHEN.includes(c.category)).reduce((sum, c) => sum + c.totalPaise, 0);
  const credit = counted.filter((e) => e.paymentMethod === "CREDIT");
  const all = (monthItems?.items ?? []).filter((e) => !e.voided);
  const withReceipt = all.filter((e) => e.hasReceipt).length;
  const diff = s && previous ? s.totalPaise - previous.totalPaise : null;
  const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, "");

  return (
    <>
      <div className="flex flex-wrap gap-[1.375rem]">
        <section aria-labelledby="expense-month" className="flex min-w-0 flex-[1.35_1_26rem] flex-col gap-4 rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-label="Previous month" onClick={() => onMonth(shiftMonth(month, -1))} className="grid size-9 place-items-center rounded-full bg-white/12 hover:bg-white/20">
              <ChevronRightIcon className="size-4 rotate-180" />
            </button>
            <h2 id="expense-month" className="font-display text-2xl font-semibold">
              {monthName(month)}
            </h2>
            <button type="button" aria-label="Next month" disabled={current} onClick={() => onMonth(shiftMonth(month, 1))} className="grid size-9 place-items-center rounded-full bg-white/12 hover:bg-white/20 disabled:opacity-40">
              <ChevronRightIcon className="size-4" />
            </button>
            {current ? <span className="ml-auto rounded-full bg-white/14 px-2.5 py-1 text-xs font-semibold">So far</span> : null}
          </div>
          {summary.isError ? (
            <p className="text-sm text-[#e3efe0]">{describeError(summary.error).message}</p>
          ) : (
            <div>
              <p className="text-[0.8125rem] text-[#e3efe0]">Spent {current ? "this month" : `in ${short}`}</p>
              <p className="font-display text-[2.75rem] leading-tight font-semibold tabular-nums">{s ? formatPaise(s.totalPaise) : "…"}</p>
              <p className="mt-1 text-[0.8125rem] text-[#e3efe0]">
                {s ? `${s.count} ${s.count === 1 ? "expense" : "expenses"}` : ""}
                {diff !== null && previous && previous.totalPaise > 0 ? (
                  <>
                    {" · "}
                    <strong className="text-white">
                      {formatPaise(Math.abs(diff))} {diff <= 0 ? "less" : "more"}
                    </strong>{" "}
                    than all of {monthName(previous.month).split(" ")[0]} ({formatPaise(previous.totalPaise)})
                  </>
                ) : null}
              </p>
              {s?.foreign.length ? <p className="mt-1 text-xs text-[#e3efe0]">Also spent, not converted to rupees: {s.foreign.map((f) => formatPaise(f.totalPaise, f.currency)).join(", ")}</p> : null}
            </div>
          )}
          {monthItems && weeks.length ? (
            <div
              role="img"
              aria-label={`Spent by week: ${weeks.map((w) => `${w.label} ${formatPaise(w.paise)}`).join("; ")}`}
              className="grid h-32 items-end gap-2.5"
              style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
            >
              {weeks.map((w, i) => (
                <div key={w.label} className="flex h-full flex-col justify-end gap-1.5 text-center">
                  <span className="text-xs font-semibold">{w.paise ? rupees(w.paise) : "—"}</span>
                  <span className={`block rounded-t-xl rounded-b-sm ${i === weeks.length - 1 && current ? "bg-cream" : "bg-white/28"}`} style={{ height: `${Math.max(4, Math.round((w.paise / topWeek) * 72))}px` }} />
                  <span className="text-xs text-[#e3efe0]">{w.label}</span>
                </div>
              ))}
            </div>
          ) : null}
          {monthItems?.truncated ? <p className="text-xs text-[#e3efe0]">The weeks count the newest 200 expenses of the month.</p> : null}
        </section>

        <section aria-labelledby="expense-where" className="flex min-w-0 flex-[1_1_21rem] flex-col gap-3 rounded-[1.75rem] border border-[#efe6da] bg-white px-5 py-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 id="expense-where" className="font-display text-xl font-semibold">
              Where it went
            </h2>
            {cats.length ? <span className="text-xs text-[#6b6158]">Tap one to filter</span> : null}
          </div>
          {cats.length === 0 ? (
            <p className="text-sm text-[#6b6158]">{s ? `Nothing spent in ${short} yet.` : "…"}</p>
          ) : (
            <ul className="space-y-1">
              {cats.map((c) => (
                <li key={c.category}>
                  <button
                    type="button"
                    aria-pressed={category === c.category}
                    onClick={() => onCategory(c.category)}
                    className={`flex w-full items-center gap-3 rounded-2xl px-2.5 py-1.5 text-left ${category === c.category ? "bg-cream ring-[1.5px] ring-leaf ring-inset" : "hover:bg-cream/60"}`}
                  >
                    <CategoryIcon category={c.category} size="sm" />
                    <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <span className="flex justify-between gap-2 text-[0.8125rem]">
                        <span className="truncate font-semibold">
                          {EXPENSE_CATEGORY_LABELS[c.category]} · {c.count}
                        </span>
                        <span className="font-semibold tabular-nums">{formatPaise(c.totalPaise)}</span>
                      </span>
                      <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-[#f3ece2]">
                        <span className={`block h-full rounded-full ${CATEGORY_LOOK[c.category].bar}`} style={{ width: `${Math.max(4, Math.round((c.totalPaise / topCat) * 100))}%` }} />
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section aria-label={`${monthName(month)} at a glance`} className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <Glance
          label="Kitchen supplies"
          value={s ? formatPaise(kitchen) : null}
          hint={s && s.totalPaise ? `Groceries, vegetables and dairy · ${Math.round((kitchen / s.totalPaise) * 100)}% of the month` : "Groceries, vegetables and dairy"}
          tone="bg-[#ebf6f0] text-[#1f6a49]"
          icon={CATEGORY_LOOK.GROCERY.icon}
        />
        <Glance label="Average a day" value={s ? formatPaise(Math.round(s.totalPaise / Math.max(days, 1))) : null} hint={`Over ${days} ${days === 1 ? "day" : "days"}${current ? " so far" : ""}`} tone="bg-brand-50 text-brand-700" icon="M3 17l6-6 4 4 8-8M15 7h6v6" />
        <Glance
          label="Bought on credit"
          value={monthItems ? formatPaise(credit.reduce((sum, e) => sum + e.totalPaise, 0)) : null}
          hint={monthItems ? `${credit.length} ${credit.length === 1 ? "bill" : "bills"} marked “on credit”` : "Bills marked “on credit”"}
          tone="bg-[#fdf6e9] text-[#845a15]"
          icon="M12 8v4l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18"
        />
        <Glance
          label="With a receipt photo"
          value={monthItems ? `${withReceipt} of ${all.length}` : null}
          hint={monthItems ? (all.length - withReceipt ? `${all.length - withReceipt} without a bill attached` : "Every bill is attached") : "Bills with a photo"}
          tone="bg-[#f3ece2] text-[#5b4636]"
          icon="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"
        />
      </section>
    </>
  );
}

function Glance({ label, value, hint, tone, icon }: { label: string; value: string | null; hint: string; tone: string; icon: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-3xl border border-[#efe6da] bg-white px-4 py-[1.125rem] sm:px-5">
      <span className="flex items-center justify-between gap-2">
        <span className="text-[0.8125rem] font-semibold text-[#5b524a]">{label}</span>
        <span aria-hidden="true" className={`grid size-[2.125rem] place-items-center rounded-xl ${tone}`}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-[1.0625rem]">
            <path d={icon} />
          </svg>
        </span>
      </span>
      <span className="font-display text-[clamp(1.25rem,5.2vw,1.75rem)] leading-none font-semibold tabular-nums">{value ?? <span className="text-stone-300">–</span>}</span>
      <span className="text-xs text-[#6b6158]">{hint}</span>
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
  const stockable = GROCERY.includes(e.category) && e.lines.length > 0;
  const stocked = e.lines.filter((l) => l.stock).length;
  const lineSum = e.lines.reduce((sum, l) => sum + l.amountPaise, 0);
  const soft = e.voided ? "text-[#5b524a]" : "text-[#e3efe0]";
  return (
    <div className="space-y-[1.375rem]">
      <Link to={base} className="inline-flex items-center gap-1.5 text-[0.8125rem] font-semibold text-brand-700 hover:underline">
        <ChevronRightIcon className="size-4 rotate-180" />
        Back to Expenses
      </Link>
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <p className="text-[0.8125rem] font-semibold text-brand-700">{formatMenuDate(e.spentOn)}</p>
          <h1 className={`mt-1 font-display text-[2rem] leading-[1.05] sm:text-[2.5rem] font-semibold tracking-[-0.02em] break-words ${e.voided ? "text-[#6b6158] line-through" : "text-charcoal"}`}>{e.vendor}</h1>
        </div>
        {e.voided || editing ? null : (
          <>
            <Button onClick={() => (update.reset(), setEditing(true))}>Correct</Button>
            <Button onClick={() => setVoiding(!voiding)} aria-expanded={voiding} className="border-[#efc0b3] text-brand-700">
              Void
            </Button>
          </>
        )}
      </div>
      {e.voided ? <Alert tone="warning" title="Voided">{e.voidReason}</Alert> : null}
      {voiding ? (
        <section aria-label="Void this expense" className="space-y-3 rounded-3xl border border-[#efc0b3] bg-brand-50 p-5">
          <label className={labelClass}>
            Why is this expense void?
            <input className={inputClass} value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="For example: entered twice" />
          </label>
          <p className="text-xs text-[#5b524a]">It stays in the history but no longer counts. Stock already added is not removed; correct that in Inventory.</p>
          {cancel.isError ? <Alert tone="error">{describeError(cancel.error).message}</Alert> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setVoiding(false)}>Keep it</Button>
            <Button variant="danger" loading={cancel.isPending} disabled={reason.trim().length < 3} onClick={() => cancel.mutate()}>
              Void expense
            </Button>
          </div>
        </section>
      ) : null}

      {editing ? (
        <section aria-label="Correct expense" className="rounded-[1.75rem] border border-[#efe6da] bg-white p-5 sm:p-6">
          <ExpenseForm initial={valuesFromExpense(e)} saving={update.isPending} error={update.error} submitLabel="Save correction" onSubmit={update.mutate} onCancel={() => setEditing(false)} />
        </section>
      ) : (
        <div className="flex flex-wrap items-start gap-[1.375rem]">
          <div className="min-w-0 flex-[2_1_32rem] space-y-[1.375rem]">
            <section aria-label="Details" className={`flex flex-wrap items-end gap-x-7 gap-y-4 rounded-[1.75rem] px-6 py-5 ${e.voided ? "bg-[#f3ece2] text-charcoal" : "bg-leaf text-white"}`}>
              <div className="mr-auto">
                <p className={`text-[0.8125rem] ${soft}`}>Paid</p>
                <p className="font-display text-[2.75rem] leading-tight font-semibold tabular-nums">{formatPaise(e.totalPaise, e.currency)}</p>
                {e.taxPaise ? (
                  <p className={`text-[0.8125rem] ${soft}`}>
                    {e.lines.length ? `Items ${formatPaise(lineSum, e.currency)} · ` : ""}Includes tax of {formatPaise(e.taxPaise, e.currency)}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                <span className={`rounded-full px-3 py-1.5 ${e.voided ? "bg-white" : "bg-white/14"}`}>{EXPENSE_CATEGORY_LABELS[e.category]}</span>
                <span className={`rounded-full px-3 py-1.5 ${e.voided ? "bg-white" : "bg-white/14"}`}>{EXPENSE_PAYMENT_LABELS[e.paymentMethod]}</span>
                {stockable ? (
                  <span className="rounded-full bg-cream px-3 py-1.5 text-leaf-dark">
                    {stocked} of {e.lines.length} items in stock
                  </span>
                ) : null}
              </div>
            </section>

            {e.lines.length ? (
              <section aria-labelledby="expense-items" className="overflow-hidden rounded-[1.75rem] border border-[#efe6da] bg-white">
                <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pt-[1.125rem] pb-2.5">
                  <h2 id="expense-items" className="font-display text-xl font-semibold">
                    Items
                  </h2>
                  {stockable && !e.voided ? <span className="text-[0.8125rem] text-[#5b524a]">Add each grocery item to stock once; it then can't change here.</span> : null}
                </div>
                <ul aria-label="Items">
                  {e.lines.map((l) => (
                    <Line key={l.id} line={l} expense={e} messId={messId} onStocked={saved} />
                  ))}
                </ul>
              </section>
            ) : null}

            <section aria-label="Change history" className="rounded-[1.75rem] border border-[#efe6da] bg-white px-5 py-[1.125rem]">
              <h2 className="mb-3 font-display text-xl font-semibold">History</h2>
              <ol className="space-y-3.5">
                {[...e.history].reverse().map((h) => (
                  <li key={`${h.version}-${h.action}`} className="flex gap-3">
                    <span aria-hidden="true" className={`mt-1 size-3 shrink-0 rounded-full ring-4 ring-cream ${HISTORY_DOT[h.action]}`} />
                    <span className="min-w-0 text-sm">
                      {h.changes.length ? (
                        h.changes.map((c) => (
                          <span key={c} className="block font-semibold break-words">
                            {c}
                          </span>
                        ))
                      ) : (
                        <span className="block font-semibold">{HISTORY_LABEL[h.action]}</span>
                      )}
                      <span className="block text-xs text-[#6b6158]">
                        {h.by} · {new Date(h.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          </div>

          <aside className="min-w-0 flex-[1_1_19rem] space-y-[1.375rem]">
            {e.receiptId ? (
              <section aria-label="Receipt" className="space-y-3 rounded-[1.75rem] bg-[#efe6da] p-[1.125rem]">
                <h2 className="font-display text-lg font-semibold">Receipt</h2>
                <img src={receiptImageUrl(messId, e.receiptId)} alt="Receipt" className="max-h-[26rem] w-full rounded-xl bg-white object-contain shadow-[0_14px_30px_-20px_rgba(37,37,37,0.5)]" />
                <a href={receiptImageUrl(messId, e.receiptId)} target="_blank" rel="noreferrer" className="block text-center text-[0.8125rem] font-semibold text-brand-700 hover:underline">
                  Open full photo
                </a>
              </section>
            ) : null}
            <section aria-labelledby="expense-facts" className="rounded-[1.75rem] border border-[#efe6da] bg-white px-5 py-[1.125rem]">
              <h2 id="expense-facts" className="mb-2.5 font-display text-lg font-semibold">
                Bill details
              </h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-2.5 text-sm">
                <dt className="text-[#6b6158]">Category</dt>
                <dd className="font-semibold">{EXPENSE_CATEGORY_LABELS[e.category]}</dd>
                <dt className="text-[#6b6158]">Paid by</dt>
                <dd className="font-semibold">{EXPENSE_PAYMENT_LABELS[e.paymentMethod]}</dd>
                {e.invoiceNumber ? (
                  <>
                    <dt className="text-[#6b6158]">Invoice number</dt>
                    <dd className="font-semibold break-words">{e.invoiceNumber}</dd>
                  </>
                ) : null}
                {e.gstin ? (
                  <>
                    <dt className="text-[#6b6158]">GSTIN</dt>
                    <dd className="font-semibold break-all">{e.gstin}</dd>
                  </>
                ) : null}
                {e.notes ? (
                  <>
                    <dt className="text-[#6b6158]">Notes</dt>
                    <dd className="break-words">{e.notes}</dd>
                  </>
                ) : null}
              </dl>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}

const HISTORY_DOT = { CREATED: "bg-brand-600", EDITED: "bg-[#c98a2b]", STOCKED: "bg-leaf", VOIDED: "bg-[#6b6158]" } as const;
const HISTORY_LABEL = { CREATED: "Saved", EDITED: "Saved with no changes", STOCKED: "Added to stock", VOIDED: "Voided" } as const;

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
    <li className="space-y-2 border-t border-[#f3ece2] px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-[1_1_12rem]">
          <span className="block font-semibold break-words text-charcoal">{line.name}</span>
          {line.quantity || line.unitPricePaise !== null ? (
            <span className="block text-xs text-[#6b6158]">
              {line.quantity ?? ""}
              {line.quantity && line.unitPricePaise !== null ? " × " : ""}
              {line.unitPricePaise !== null ? formatPaise(line.unitPricePaise, expense.currency) : ""}
            </span>
          ) : null}
        </span>
        <span className="min-w-20 text-right font-semibold tabular-nums">{formatPaise(line.amountPaise, expense.currency)}</span>
        <span className="flex w-48 justify-end">
          {line.stock ? (
            <Pill tone="leaf">
              <CheckIcon className="size-3.5" />
              In stock · {line.stock.quantity} {STOCK_UNIT_LABELS[line.stock.unit as keyof typeof STOCK_UNIT_LABELS]}
            </Pill>
          ) : canStock ? (
            <Button size="xs" aria-label={`Add ${line.name} to inventory`} aria-expanded={open} onClick={() => setOpen(!open)}>
              <PlusIcon className="size-3.5" />
              Add to stock
            </Button>
          ) : null}
        </span>
      </div>
      {line.stock && line.stock.itemName.toLowerCase() !== line.name.toLowerCase() ? <p className="text-xs text-[#1f6a49]">In inventory as {line.stock.itemName}</p> : null}
      {open && canStock ? (
        <div className="space-y-2 rounded-2xl border border-[#efe6da] bg-cream p-3.5">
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
