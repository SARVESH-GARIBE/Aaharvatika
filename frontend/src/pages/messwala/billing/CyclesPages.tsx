import { IMAGES } from "../../../lib/images";
import { dismissUncoveredRequestSchema, type BillingCycleView, type OpenCyclePreviewResponse, type UncoveredCollectionView } from "@aaharvatika/shared";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../../../components/ui/Alert";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { backLinkClass, linkClass } from "../../../components/ui/styles";
import { useToast } from "../../../components/ui/Toast";
import { ApiError } from "../../../lib/api-client";
import * as billingApi from "../../../features/billing/billing.api";
import { describeBillingError } from "../../../features/billing/billing-errors";
import { useBillingMutation, useClosePreview, useCycles, useCycleSummary, useReconciliation, useStatement } from "../../../features/billing/billing.queries";
import { formatPaise } from "../../../features/billing/money";
import { billingPaths } from "../../../features/billing/paths";
import { Amount, BillingGate, ENTRY_LABEL, ErrorNote, Failed, FormDialog, Section, StatCard, TextArea, formatDay, formatMonth } from "../../../features/billing/ui";
import { cycleBadge } from "./BillingOverviewPage";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, CloseIcon, PlusIcon } from "../../../components/ui/icons";
import { BillingHeader, Panel, daysBetween } from "../../../features/billing/look";

const BLOCKERS: Record<string, string> = {
  CYCLE_ALREADY_CLOSED: "This month is already closed.",
  PREVIOUS_CYCLE_OPEN: "An earlier month is still open: close it first.",
  NEXT_CYCLE_NOT_OPEN: "Open the next month first (there must always be an open month to post into).",
  CYCLE_NOT_OVER: "The month is not over yet.",
  CYCLE_NOT_SETTLED: "Some meal passes for this month are still valid.",
};

// ── List and opening ────────────────────────────────────────────────────────────────────────────────────

export function CyclesPage() {
  return <BillingGate>{({ messId, mayManage }) => <Cycles messId={messId} mayManage={mayManage} />}</BillingGate>;
}

function Cycles({ messId, mayManage }: { messId: string; mayManage: boolean }) {
  const cycles = useCycles(messId);
  const [opening, setOpening] = useState<string | null>(null);
  const toast = useToast();
  const data = cycles.data;
  const current = data ? (data.cycles.find((c) => c.state === "OPEN" && c.periodStart <= data.businessDate && data.businessDate <= c.periodEnd) ?? data.cycles.find((c) => c.state === "OPEN") ?? null) : null;
  const oldestOpen = data?.cycles.find((c) => c.state === "OPEN") ?? null;
  const next = data?.nextMonthToOpen ?? null;
  return (
    <div className="space-y-[1.375rem]">
      <BillingHeader title="Billing cycles" description="Each month opens with its plan fees, runs, and closes with a statement for every student." />
      {cycles.isPending ? (
        <ListSkeleton label="Loading billing cycles…" rows={3} />
      ) : cycles.isError ? (
        <Failed title="Could not load billing cycles" error={cycles.error} retry={() => void cycles.refetch()} />
      ) : cycles.data.cycles.length === 0 ? (
        <>
          <EmptyState title="No billing month opened yet" image={IMAGES.emptyStates.emptyPlate}>
            {next ? (
              <>Open {formatMonth(next)} to start billing.</>
            ) : (
              <>
                Billing needs a policy in effect.{" "}
                <Link to={billingPaths.policy(messId)} className={linkClass}>
                  Set the billing policy
                </Link>
                .
              </>
            )}
          </EmptyState>
          {mayManage && next ? <NextMonth month={next} onOpen={() => setOpening(next)} /> : null}
        </>
      ) : (
        <>
          <div className="grid gap-[1.375rem] lg:grid-cols-[1.35fr_1fr]">
            {current ? <CurrentMonth messId={messId} cycle={current} businessDate={cycles.data.businessDate} /> : null}
            {oldestOpen ? <BeforeClose messId={messId} cycleId={oldestOpen.id} month={oldestOpen.month} mayManage={mayManage} /> : null}
          </div>
          {mayManage && next ? <NextMonth month={next} onOpen={() => setOpening(next)} /> : null}
          <Panel title="Every month" bodyClass="pb-2">
            <ul aria-label="Billing cycles" className="relative">
              {[...cycles.data.cycles].reverse().map((c, i, all) => (
                <li key={c.id} className="relative flex flex-wrap items-center gap-x-3 gap-y-1 py-3 pr-5 pl-12 text-sm">
                  {i < all.length - 1 ? <span aria-hidden="true" className="absolute top-7 bottom-[-0.75rem] left-[1.6875rem] w-px bg-[#efe6da]" /> : null}
                  <span aria-hidden="true" className={`absolute top-[1.0625rem] left-5 grid size-4 place-items-center rounded-full ring-4 ring-white ${c.state === "OPEN" ? "bg-leaf" : "bg-[#d9cbb8]"}`} />
                  <Link to={billingPaths.cycle(messId, c.id)} className="font-display text-base font-semibold text-charcoal hover:text-brand-700">
                    {formatMonth(c.month)}
                  </Link>
                  {cycleBadge(c)}
                  {c.id === current?.id ? <Badge tone="brand">Current</Badge> : null}
                  <span className="w-full text-xs text-[#6b6158] sm:w-auto">
                    Opened by {c.openedByName}
                    {c.closedByName ? ` · closed by ${c.closedByName}` : ""}
                  </span>
                  <Link to={billingPaths.cycle(messId, c.id)} className="ml-auto text-[0.8125rem] font-semibold text-brand-700 hover:underline">
                    {c.state === "CLOSED" ? "Statements" : "See the month"}
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </>
      )}
      {opening ? (
        <OpenCycleDialog
          messId={messId}
          month={opening}
          onClose={() => setOpening(null)}
          onDone={(m) => {
            setOpening(null);
            toast.show("success", m);
          }}
        />
      ) : null}
    </div>
  );
}

function CurrentMonth({ messId, cycle, businessDate }: { messId: string; cycle: BillingCycleView; businessDate: string }) {
  const total = daysBetween(cycle.periodStart, cycle.periodEnd) + 1;
  const day = Math.min(total, Math.max(0, daysBetween(cycle.periodStart, businessDate) + 1));
  const over = businessDate > cycle.periodEnd;
  const steps: Array<{ label: string; note: string; state: "done" | "now" | "todo" }> = [
    { label: "Opened", note: `by ${cycle.openedByName}`, state: "done" },
    { label: "Plan fees posted", note: "When the month opened", state: "done" },
    { label: "Month running", note: over ? `All ${total} days done` : `Day ${day} of ${total}`, state: over ? "done" : "now" },
    { label: "Close & statements", note: over ? "Ready when nothing blocks it" : `After ${formatDay(cycle.periodEnd, "short")}`, state: over ? "now" : "todo" },
  ];
  return (
    <section aria-label="Current billing month" className="flex flex-col gap-5 rounded-[1.75rem] bg-leaf px-6 py-5 text-white">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[0.8125rem] font-semibold text-[#e3efe0]">This month</p>
          <h2 className="font-display text-[1.75rem] leading-tight font-semibold">{formatMonth(cycle.month)}</h2>
          <p className="text-[0.8125rem] text-[#e3efe0]">
            {formatDay(cycle.periodStart, "short")} – {formatDay(cycle.periodEnd, "short")}
          </p>
        </div>
        <Link to={billingPaths.cycle(messId, cycle.id)} className="inline-flex items-center gap-1.5 rounded-full bg-cream px-4 py-2 text-[0.8125rem] font-semibold text-leaf-dark hover:bg-white">
          See the month
          <ChevronRightIcon className="size-4" />
        </Link>
      </div>
      <ol aria-label="Month progress" className="grid gap-3 sm:grid-cols-4">
        {steps.map((s, i) => (
          <li key={s.label} className="flex gap-2.5 sm:flex-col">
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold ${s.state === "done" ? "bg-cream text-leaf-dark" : s.state === "now" ? "bg-white/20 text-white ring-2 ring-cream" : "bg-white/10 text-white/60"}`}>
                {s.state === "done" ? <CheckIcon className="size-3.5" /> : i + 1}
              </span>
              {i < steps.length - 1 ? <span aria-hidden="true" className={`hidden h-0.5 flex-1 rounded-full sm:block ${s.state === "done" ? "bg-cream/70" : "bg-white/15"}`} /> : null}
            </span>
            <span>
              <span className={`block text-[0.8125rem] font-semibold ${s.state === "todo" ? "text-white/70" : ""}`}>{s.label}</span>
              <span className="block text-xs text-[#e3efe0]">{s.note}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function BeforeClose({ messId, cycleId, month, mayManage }: { messId: string; cycleId: string; month: string; mayManage: boolean }) {
  const preview = useClosePreview(messId, cycleId, mayManage);
  const recon = useReconciliation(messId, cycleId);
  const checks: Array<{ ok: boolean | null; label: string }> = [];
  if (preview.data) {
    if (preview.data.blockers.length === 0) checks.push({ ok: true, label: "Nothing blocks closing" });
    for (const b of preview.data.blockers) checks.push({ ok: false, label: BLOCKERS[b] ?? b });
    checks.push({ ok: preview.data.pendingEvents === 0, label: preview.data.pendingEvents === 0 ? "No late events waiting" : `${preview.data.pendingEvents} late events waiting to settle` });
    checks.push({ ok: preview.data.failedEvents === 0, label: preview.data.failedEvents === 0 ? "No failed events" : `${preview.data.failedEvents} failed events to retry` });
  }
  if (recon.data) checks.push({ ok: recon.data.balanced, label: recon.data.balanced ? "Ledger balanced" : "Ledger does not balance" });
  return (
    <Panel
      title="Before you can close"
      actions={
        <Link to={billingPaths.cycle(messId, cycleId)} className={linkClass}>
          {formatMonth(month)}
        </Link>
      }
    >
      {!mayManage ? (
        <p className="text-sm text-[#6b6158]">Only a messwala who manages billing can see what blocks closing.</p>
      ) : preview.isPending ? (
        <p className="text-sm text-[#6b6158]">Checking…</p>
      ) : preview.isError ? (
        <Failed title="Could not check the month" error={preview.error} retry={() => void preview.refetch()} />
      ) : (
        <ul aria-label="Close checklist" className="space-y-2.5 text-sm">
          {checks.map((c) => (
            <li key={c.label} className="flex items-start gap-2.5">
              <span aria-hidden="true" className={`mt-px grid size-5 shrink-0 place-items-center rounded-full ${c.ok ? "bg-[#e3efe0] text-leaf-dark" : "bg-brand-50 text-brand-700"}`}>
                {c.ok ? <CheckIcon className="size-3" /> : <CloseIcon className="size-3" />}
              </span>
              <span className={c.ok ? "text-[#5b524a]" : "font-medium text-charcoal"}>{c.label}</span>
            </li>
          ))}
          {preview.data ? (
            <li className="mt-3 rounded-2xl border border-dashed border-[#d9cbb8] bg-cream px-3.5 py-2.5 text-xs text-[#5b524a]">
              Closing would post {preview.data.toPost.count} entries: charges {formatPaise(preview.data.toPost.chargesPaise)}, credits {formatPaise(preview.data.toPost.creditsPaise)}.
            </li>
          ) : null}
        </ul>
      )}
    </Panel>
  );
}

function NextMonth({ month, onOpen }: { month: string; onOpen: () => void }) {
  return (
    <section aria-label="Next month" className="flex flex-wrap items-center gap-4 rounded-3xl border-2 border-dashed border-[#e2d5c3] bg-white/60 px-5 py-4">
      <span aria-hidden="true" className="grid size-10 place-items-center rounded-xl bg-[#e3efe0] text-leaf-dark">
        <PlusIcon className="size-5" />
      </span>
      <div className="mr-auto">
        <h2 className="font-display text-lg font-semibold text-charcoal">{formatMonth(month)} can be opened</h2>
        <p className="text-sm text-[#6b6158]">You will see every plan fee before anything is posted.</p>
      </div>
      <Button variant="primary" onClick={onOpen}>
        Open {formatMonth(month)}…
      </Button>
    </section>
  );
}

/** Step 1: the server's preview of every fee (with its hash). Step 2: open exactly what was previewed. */
function OpenCycleDialog({ messId, month, onClose, onDone }: { messId: string; month: string; onClose: () => void; onDone: (message: string) => void }) {
  const preview = useBillingMutation(messId, () => billingApi.previewOpenCycle(messId, month));
  const open = useBillingMutation(messId, (p: OpenCyclePreviewResponse) => billingApi.openCycle(messId, month, p.previewHash));
  const [data, setData] = useState<OpenCyclePreviewResponse | null>(null);
  const started = useRef(false);
  const { mutate: runPreview } = preview;
  // The preview is read-only on the server; it is asked for once when the dialog opens.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    runPreview(undefined, { onSuccess: setData });
  }, [runPreview]);
  const stale = open.error instanceof ApiError && open.error.code === "PREVIEW_STALE";
  return (
    <FormDialog
      title={`Open ${formatMonth(month)}?`}
      onClose={onClose}
      pending={preview.isPending || open.isPending}
      error={open.error ?? (data ? null : preview.error)}
      submitLabel={stale ? "Preview again" : `Open ${formatMonth(month)}`}
      submitDisabled={!data && !preview.isError}
      onSubmit={() => {
        if (stale || !data) {
          open.reset();
          preview.mutate(undefined, { onSuccess: setData });
          return;
        }
        open.mutate(data, { onSuccess: (r) => onDone(`${formatMonth(month)} opened: ${r.fees.length} plan fee${r.fees.length === 1 ? "" : "s"} posted (${formatPaise(r.totalFeesPaise)}).`) });
      }}
    >
      {preview.isPending ? <ListSkeleton label="Preparing the preview…" rows={2} /> : null}
      {data ? (
        <>
          <p>
            These plan fees will be posted to student accounts when you open the month. Partial months are prorated by covered meals. Nothing is posted until you confirm.
          </p>
          {data.fees.length === 0 ? (
            <Alert tone="info">No subscription covers this month: no fee will be posted.</Alert>
          ) : (
            <div className="-mx-2 max-h-72 overflow-auto">
              <table aria-label="Fees to post" className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-white text-slate-600">
                  <tr>
                    <th className="px-2 py-1.5">Student</th>
                    <th className="px-2 py-1.5">Plan</th>
                    <th className="px-2 py-1.5">Dates</th>
                    <th className="px-2 py-1.5 text-right">Meals</th>
                    <th className="px-2 py-1.5 text-right">Fee</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.fees.map((f) => (
                    <tr key={f.subscriptionId}>
                      <td className="px-2 py-1.5 font-medium text-charcoal">{f.studentName}</td>
                      <td className="px-2 py-1.5">
                        {f.planName} v{f.planVersion}
                      </td>
                      <td className="px-2 py-1.5">
                        {formatDay(f.coverageFrom, "short")} – {formatDay(f.coverageTo, "short")}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        {f.coveredMeals}/{f.scheduledMeals}
                      </td>
                      <td className="px-2 py-1.5 text-right" title={`Meal part ${formatPaise(f.mealPartPaise)} + fixed part ${formatPaise(f.fixedPartPaise)}`}>
                        <Amount paise={f.feePaise} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="font-semibold text-charcoal">Total to post: {formatPaise(data.totalFeesPaise)}</p>
          {stale ? <Alert tone="warning">Something changed since this preview. Preview again before opening.</Alert> : null}
        </>
      ) : null}
    </FormDialog>
  );
}

// ── One cycle: summary, close, reconciliation ─────────────────────────────────────────────────────────

export function CycleDetailPage() {
  const { cycleId = "" } = useParams();
  return <BillingGate>{({ messId, mayManage }) => <CycleDetail key={cycleId} messId={messId} cycleId={cycleId} mayManage={mayManage} />}</BillingGate>;
}

function CycleDetail({ messId, cycleId, mayManage }: { messId: string; cycleId: string; mayManage: boolean }) {
  const summary = useCycleSummary(messId, cycleId);
  const rec = useReconciliation(messId, cycleId);
  const open = summary.data?.cycle.state === "OPEN";
  const closePreview = useClosePreview(messId, cycleId, mayManage && open);
  const close = useBillingMutation(messId, () => billingApi.closeCycle(messId, cycleId));
  const retry = useBillingMutation(messId, () => billingApi.retryOutbox(messId));
  const [confirming, setConfirming] = useState(false);
  const [dismissing, setDismissing] = useState<UncoveredCollectionView | null>(null);
  const toast = useToast();

  const back = (
    <nav aria-label="Billing" className="text-sm">
      <Link to={billingPaths.cycles(messId)} className={backLinkClass} aria-label="Back to Billing cycles" title="Back to Billing cycles">
        <ArrowLeftIcon className="size-4" />
      </Link>
    </nav>
  );
  if (summary.isPending) {
    return (
      <div className="space-y-5">
        {back}
        <ListSkeleton label="Loading the cycle…" rows={4} />
      </div>
    );
  }
  if (summary.isError) {
    return (
      <div className="space-y-5">
        {back}
        <Failed title="Could not load this cycle" error={summary.error} retry={() => void summary.refetch()} />
      </div>
    );
  }
  const s = summary.data;
  const c = s.cycle;
  const blockers = closePreview.data?.blockers ?? [];
  const waiting = (closePreview.data?.pendingEvents ?? 0) + (closePreview.data?.failedEvents ?? 0);

  return (
    <div className="space-y-5">
      {back}
      <PageHeader
        eyebrow="Billing cycle"
        title={
          <span className="flex flex-wrap items-center gap-3">
            {formatMonth(c.month)} {cycleBadge(c)}
          </span>
        }
        description={
          <>
            {formatDay(c.periodStart, "short")} – {formatDay(c.periodEnd, "short")} · opened by {c.openedByName}
            {c.closedByName ? ` · closed by ${c.closedByName}` : ""}
          </>
        }
      />

      <section aria-label="Cycle totals" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Opening balance">{formatPaise(s.totals.openingBalancePaise)}</StatCard>
        <StatCard label="Fees posted">{formatPaise(s.totals.feesPaise)}</StatCard>
        <StatCard label="Payments received">{formatPaise(-s.totals.paymentsPaise)}</StatCard>
        <StatCard label={s.basis === "FROZEN" ? "Closing balance (frozen)" : "Balance so far (posted)"}>{formatPaise(s.totals.closingBalancePaise)}</StatCard>
      </section>

      {open && mayManage ? (
        <Section title="Close this month">
          {closePreview.isPending ? (
            <ListSkeleton label="Checking whether the month can close…" rows={1} />
          ) : closePreview.isError ? (
            <Failed title="Could not check the close" error={closePreview.error} retry={() => void closePreview.refetch()} />
          ) : (
            <div className="space-y-3 text-sm">
              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard label="Pending settlement — charges" tone="pending" hint="Not yet posted">
                  {formatPaise(closePreview.data.toPost.chargesPaise)}
                </StatCard>
                <StatCard label="Pending settlement — credits" tone="pending" hint="Not yet posted">
                  {formatPaise(closePreview.data.toPost.creditsPaise)}
                </StatCard>
                <StatCard label="Entries to post" tone="pending" hint={`${closePreview.data.toPost.reversals} reversal(s) · ${closePreview.data.accounts} account(s)`}>
                  {closePreview.data.toPost.count}
                </StatCard>
              </div>
              {blockers.length > 0 ? (
                <Alert tone="warning" title="This month cannot close yet">
                  <ul className="list-disc pl-5">
                    {blockers.map((b) => (
                      <li key={b}>{BLOCKERS[b] ?? b}</li>
                    ))}
                  </ul>
                </Alert>
              ) : null}
              {waiting > 0 ? (
                <Alert tone="warning" title="Late meal events are waiting">
                  {closePreview.data.pendingEvents} pending, {closePreview.data.failedEvents} failed. Closing settles them into this month; a failure stops the close. See Reconciliation below.
                </Alert>
              ) : null}
              <Button variant="primary" disabled={blockers.length > 0} onClick={() => (close.reset(), setConfirming(true))}>
                Close {formatMonth(c.month)}…
              </Button>
            </div>
          )}
        </Section>
      ) : null}

      <Section title="Reconciliation">
        {rec.isPending ? (
          <ListSkeleton label="Loading reconciliation…" rows={2} />
        ) : rec.isError ? (
          <Failed title="Could not load reconciliation" error={rec.error} retry={() => void rec.refetch()} />
        ) : (
          <div className="space-y-4 text-sm">
            <p>
              {rec.data.balanced ? <Badge tone="success">Balanced</Badge> : <Badge tone="danger">Not balanced</Badge>} Opening {formatPaise(rec.data.openingTotalPaise)} + posted{" "}
              {formatPaise(rec.data.postedTotalPaise)} = closing {formatPaise(rec.data.closingTotalPaise)}
            </p>
            {rec.data.byType.length > 0 ? (
              <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                {rec.data.byType.map((t) => (
                  <li key={t.type} className="flex justify-between gap-3">
                    <span>
                      {ENTRY_LABEL[t.type as keyof typeof ENTRY_LABEL] ?? t.type} ({t.count})
                    </span>
                    <Amount paise={t.amountPaise} signed />
                  </li>
                ))}
              </ul>
            ) : null}

            <div>
              <h3 className="mb-1.5 font-semibold">
                Uncovered collections{" "}
                {rec.data.uncoveredPolicy === "FLAG" ? (
                  <span className="font-normal text-slate-600">
                    · {rec.data.openUncoveredCount} to review of {rec.data.uncoveredCollections.length}
                  </span>
                ) : null}
              </h3>
              {rec.data.uncoveredPolicy === "IGNORE" ? (
                <p className="text-slate-600">The billing policy ignores collections no plan covers.</p>
              ) : rec.data.uncoveredCollections.length === 0 ? (
                <p className="text-slate-600">Every counted collection was covered by a plan or an extra-meal order.</p>
              ) : (
                <>
                  <p className="mb-2 text-xs text-slate-600">Never charged automatically. Dismiss one when no charge is due, or charge it with a ledger adjustment on the student&apos;s account.</p>
                  <ul aria-label="Uncovered collections" className="divide-y divide-line">
                    {rec.data.uncoveredCollections.map((u) => (
                      <li key={u.collectionId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                        <Link to={billingPaths.account(messId, u.memberId)} className={linkClass}>
                          {u.studentName}
                        </Link>
                        <span className="text-slate-600">
                          {u.mealName} · {formatDay(u.date, "short")}
                        </span>
                        {u.dismissal ? (
                          <>
                            <Badge tone="neutral">Dismissed</Badge>
                            <span className="w-full text-xs text-slate-600">
                              {u.dismissal.reason} — {u.dismissal.dismissedByName}
                            </span>
                          </>
                        ) : (
                          <>
                            <Badge tone="warning">To review</Badge>
                            {mayManage ? (
                              <Button size="xs" className="ml-auto" onClick={() => setDismissing(u)}>
                                Dismiss…
                              </Button>
                            ) : null}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">Late meal events waiting</h3>
                {mayManage && rec.data.pendingEvents.length > 0 ? (
                  <Button
                    size="xs"
                    loading={retry.isPending}
                    onClick={() => retry.mutate(undefined, { onSuccess: (r) => toast.show("success", `Retried ${r.reset} event(s): ${r.processed} settled, ${r.failed} failed.`) })}
                  >
                    Retry now
                  </Button>
                ) : null}
              </div>
              <ErrorNote error={retry.error} />
              {rec.data.pendingEvents.length === 0 ? (
                <p className="text-slate-600">None. Collections and voids after a month closed have all been settled.</p>
              ) : (
                <ul aria-label="Pending events" className="divide-y divide-line">
                  {rec.data.pendingEvents.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                      <span>{e.studentName}</span>
                      <span className="text-slate-600">{formatDay(e.serviceDate, "short")}</span>
                      <Badge tone={e.status === "FAILED" ? "danger" : "warning"}>{e.status === "FAILED" ? "Failed" : "Pending"}</Badge>
                      <span className="text-xs text-slate-600">
                        {e.attempts} attempt(s){e.lastErrorCode ? ` · ${e.lastErrorCode}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {rec.data.lateCorrections.length > 0 ? (
              <div>
                <h3 className="mb-1.5 font-semibold">Late corrections settled into this month</h3>
                <ul className="divide-y divide-line">
                  {rec.data.lateCorrections.map((e) => (
                    <li key={e.id} className="flex flex-wrap gap-x-3 py-2">
                      <span>{e.studentName}</span>
                      <span className="text-slate-600">
                        meal of {formatDay(e.serviceDate, "short")} ({formatMonth(e.sourceMonth)})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </Section>

      <Section title={s.basis === "FROZEN" ? "Statements (frozen)" : "Accounts this month (posted so far)"}>
        {s.accounts.length === 0 ? (
          <p className="text-sm text-slate-600">No account has entries in this month.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto sm:mx-0">
            <table aria-label="Accounts" className="w-full min-w-[40rem] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-2 sm:px-2">Student</th>
                  <th className="px-2 py-2 text-right">Opening</th>
                  <th className="px-2 py-2 text-right">Fees</th>
                  <th className="px-2 py-2 text-right">Credits</th>
                  <th className="px-2 py-2 text-right">Add-ons</th>
                  <th className="px-2 py-2 text-right">Payments</th>
                  <th className="px-2 py-2 text-right">Closing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {s.accounts.map((a) => (
                  <tr key={a.memberId}>
                    <td className="px-4 py-2 sm:px-2">
                      {a.statementId ? (
                        <Link to={billingPaths.statement(messId, a.statementId)} className={linkClass}>
                          {a.studentName}
                        </Link>
                      ) : (
                        <Link to={billingPaths.account(messId, a.memberId)} className={linkClass}>
                          {a.studentName}
                        </Link>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount paise={a.openingBalancePaise} />
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount paise={a.feesPaise} />
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount paise={a.mealCreditsPaise} />
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount paise={a.addonChargesPaise} />
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Amount paise={a.paymentsPaise} />
                    </td>
                    <td className="px-2 py-2 text-right font-semibold">
                      <Amount paise={a.closingBalancePaise} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {confirming ? (
        <ConfirmDialog
          title={`Close ${formatMonth(c.month)}?`}
          confirmLabel="Close month"
          tone="danger"
          pending={close.isPending}
          error={close.error}
          describe={describeBillingError}
          onCancel={() => setConfirming(false)}
          onConfirm={() =>
            close.mutate(undefined, {
              onSuccess: (r) => {
                setConfirming(false);
                toast.show("success", `${formatMonth(c.month)} closed: ${r.posted} entries posted, ${r.statements} statements frozen.`);
              },
            })
          }
        >
          <ul className="list-disc space-y-1 pl-5">
            <li>Every meal of the month is settled: skip and closure credits, add-on charges and reductions are posted.</li>
            <li>Waiting late meal events are settled into this month first. If one fails, nothing is closed.</li>
            <li>Student statements are frozen. The month can never be changed again; corrections become ledger adjustments.</li>
          </ul>
        </ConfirmDialog>
      ) : null}
      {dismissing ? (
        <DismissDialog
          messId={messId}
          cycleId={cycleId}
          collection={dismissing}
          onClose={() => setDismissing(null)}
          onDone={() => {
            setDismissing(null);
            toast.show("success", "Collection dismissed: no charge.");
          }}
        />
      ) : null}
    </div>
  );
}

/** "Reviewed, no charge" for an uncovered collection. Never a ledger entry; the same request again is a no-op. */
function DismissDialog({ messId, cycleId, collection, onClose, onDone }: { messId: string; cycleId: string; collection: UncoveredCollectionView; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useBillingMutation(messId, (r: string) => billingApi.dismissUncovered(messId, cycleId, collection.collectionId, r));
  return (
    <FormDialog
      title="Dismiss this uncovered collection?"
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="Dismiss — no charge"
      onSubmit={() => {
        const r = dismissUncoveredRequestSchema.safeParse({ reason });
        if (!r.success) return setError(r.error.issues[0]?.message ?? "Give a reason");
        save.mutate(r.data.reason, { onSuccess: onDone });
      }}
    >
      <p>
        {collection.studentName} · {collection.mealName} · {formatDay(collection.date, "short")}
      </p>
      <p>No subscription or extra-meal order covered this meal. Dismissing records that no charge is due; it is permanent and creates no ledger entry.</p>
      <TextArea label="Reason (required)" value={reason} onChange={(v) => (setReason(v), setError(null))} error={error} hint="For example: “Paid in cash at the counter”. 3–300 characters." />
    </FormDialog>
  );
}

// ── A frozen statement ─────────────────────────────────────────────────────────────────────────────────

export function StatementPage() {
  const { statementId = "" } = useParams();
  return <BillingGate>{({ messId }) => <Statement key={statementId} messId={messId} statementId={statementId} />}</BillingGate>;
}

function Statement({ messId, statementId }: { messId: string; statementId: string }) {
  const st = useStatement(messId, statementId);
  if (st.isPending) return <ListSkeleton label="Loading the statement…" rows={4} />;
  if (st.isError) return <Failed title="Could not load this statement" error={st.error} retry={() => void st.refetch()} />;
  const s = st.data;
  return (
    <div className="space-y-5">
      <nav aria-label="Billing" className="text-sm">
        <Link to={billingPaths.cycle(messId, s.cycleId)} className={backLinkClass} aria-label={`Back to ${formatMonth(s.month)}`} title={`Back to ${formatMonth(s.month)}`}>
          <ArrowLeftIcon className="size-4" />
        </Link>
      </nav>
      <PageHeader eyebrow={`Statement · ${formatMonth(s.month)}`} title={s.studentName} />
      <section aria-label="Statement totals" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Opening balance">{formatPaise(s.openingBalancePaise)}</StatCard>
        <StatCard label="Fees">{formatPaise(s.feesPaise)}</StatCard>
        <StatCard label="Meal credits">{formatPaise(s.mealCreditsPaise)}</StatCard>
        <StatCard label="Add-on charges">{formatPaise(s.addonChargesPaise)}</StatCard>
        <StatCard label="Payments">{formatPaise(s.paymentsPaise)}</StatCard>
        <StatCard label="Refunds">{formatPaise(s.refundsPaise)}</StatCard>
        <StatCard label="Corrections">{formatPaise(s.correctionsPaise)}</StatCard>
        <StatCard label="Closing balance">{formatPaise(s.closingBalancePaise)}</StatCard>
      </section>
      <Section title={`Entries (${s.entryCount})`}>
        <ul aria-label="Statement lines" className="divide-y divide-line text-sm">
          {s.lines.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="w-24 text-slate-600">{formatDay(l.postedOn, "short")}</span>
              <span className="font-medium">{ENTRY_LABEL[l.type]}</span>
              {l.serviceDate ? <span className="text-xs text-slate-600">meal of {formatDay(l.serviceDate, "short")}</span> : null}
              {l.reason ? <span className="text-xs text-slate-600">{l.reason}</span> : null}
              <Amount paise={l.amountPaise} signed className="ml-auto" />
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
