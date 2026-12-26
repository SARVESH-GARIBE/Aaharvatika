import { PERMISSIONS, type PlatformInvoiceSummary, type PlatformSubscriptionStatus } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { Modal } from "../../../components/ui/Modal";
import { PageHeader } from "../../../components/ui/PageHeader";
import { ListSkeleton } from "../../../components/ui/Skeleton";
import { cardClass } from "../../../components/ui/styles";
import { can } from "../../../features/auth/permissions";
import { Failed } from "../../../features/billing/ui";
import { formatPaise } from "../../../features/billing/money";
import { describeError } from "../../../lib/errors";
import { openCheckout } from "../../../features/platform-billing/checkout";
import { usePayInvoice, usePlatformBilling, usePlatformInvoice, useVerifyPayment } from "../../../features/platform-billing/platform-billing.queries";
import { useMess } from "../../../routes/mess-context";

const STATUS: Record<PlatformSubscriptionStatus, [string, BadgeTone]> = { CURRENT: ["Up to date", "success"], PAYMENT_DUE: ["Payment due", "warning"], OVERDUE: ["Overdue", "danger"] };
const monthName = (start: string) => new Date(`${start}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const invoiceBadge = (i: PlatformInvoiceSummary): [string, BadgeTone] => (i.status === "PAID" ? ["Paid", "success"] : i.status === "VOID" ? ["Void", "neutral"] : i.overdue ? ["Overdue", "danger"] : ["Due", "warning"]);
const ATTEMPT: Record<string, [string, BadgeTone]> = { PENDING: ["Pending", "neutral"], FAILED: ["Failed", "danger"], SUCCEEDED: ["Paid", "success"], NEEDS_REVIEW: ["Being checked", "warning"] };

/**
 * What this mess pays Aaharvatika: ₹ per billable student per month. It is NOT a student charge and never appears on
 * a student's bill; the server keeps the two completely separate.
 */
export function PlatformBillingPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.PLATFORM_BILLING_MANAGE)) {
    return (
      <Alert tone="info" title="Aaharvatika fee">
        Only the messwala can see this.
      </Alert>
    );
  }
  if (membership.messStatus === "SUSPENDED") {
    return (
      <Alert tone="warning" title="This mess is suspended">
        Billing cannot be viewed or paid while a mess is suspended.
      </Alert>
    );
  }
  return <PlatformBilling messId={membership.messId} />;
}

function PlatformBilling({ messId }: { messId: string }) {
  const [confirming, setConfirming] = useState(false);
  const billing = usePlatformBilling(messId, confirming);
  const [openId, setOpenId] = useState<string | null>(null);
  const pay = usePayInvoice(messId);
  const verify = useVerifyPayment(messId);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const data = billing.data;

  // Once the webhook has marked everything paid, stop waiting.
  if (confirming && data && data.outstandingPaise === 0) setConfirming(false);

  async function payNow(invoice: PlatformInvoiceSummary) {
    setNotice(null);
    try {
      const order = await pay.mutateAsync(invoice.id);
      const result = await openCheckout({ keyId: order.keyId, orderId: order.orderId, amountPaise: order.amountPaise, description: `Aaharvatika fee, ${monthName(invoice.periodStart)}` });
      if (!result) {
        setNotice({ tone: "info", text: "The payment was not completed. Nothing was charged to this invoice." });
        return;
      }
      await verify.mutateAsync(result);
      setConfirming(true);
      setNotice({ tone: "info", text: "Payment received by the payment window. This invoice shows as paid once the bank confirms it, usually within a minute." });
    } catch (err) {
      setNotice({ tone: "error", text: describeError(err).message });
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Billing" title="Aaharvatika fee" description="The monthly fee for using Aaharvatika. Your students never pay this and it is not part of their bills." />

      {billing.isPending ? (
        <ListSkeleton label="Loading your Aaharvatika fee…" rows={3} />
      ) : billing.isError ? (
        <Failed error={billing.error} retry={() => void billing.refetch()} title="Could not load the fee" />
      ) : data ? (
        <>
          {notice ? <Alert tone={notice.tone} title={notice.tone === "error" ? "Payment problem" : "Payment"}>{notice.text}</Alert> : null}
          <section aria-label="Fee status" className={`${cardClass} grid gap-4 p-5 sm:grid-cols-3`}>
            <div>
              <p className="text-sm text-slate-600">Status</p>
              <p className="mt-1">
                <Badge tone={STATUS[data.subscriptionStatus][1]}>{STATUS[data.subscriptionStatus][0]}</Badge>
              </p>
            </div>
            <div>
              <p className="text-sm text-slate-600">Outstanding</p>
              <p className="font-mono text-2xl font-semibold tabular-nums text-charcoal">{formatPaise(data.outstandingPaise)}</p>
            </div>
            <div>
              <p className="text-sm text-slate-600">{monthName(data.currentMonth.periodStart)} so far</p>
              <p className="font-mono text-2xl font-semibold tabular-nums text-charcoal">{formatPaise(data.currentMonth.estimatedAmountPaise)}</p>
              <p className="text-xs text-slate-600">
                {data.currentMonth.billableStudents} billable {data.currentMonth.billableStudents === 1 ? "student" : "students"} × {formatPaise(data.ratePaise)}. Invoiced after the month ends.
              </p>
            </div>
          </section>

          {!data.onlinePaymentsEnabled && data.outstandingPaise > 0 ? (
            <Alert tone="info" title="Online payment is not available yet">
              Your invoices are listed below. Aaharvatika will tell you how to pay until online payment is switched on.
            </Alert>
          ) : null}

          <section aria-label="Invoices" className="space-y-3">
            <h2 className="text-base font-semibold text-charcoal">Invoices</h2>
            {data.invoices.length === 0 ? (
              <EmptyState title="No invoices yet">Your first invoice appears after the end of the month, based on your billable students.</EmptyState>
            ) : (
              <ul className={`${cardClass} divide-y divide-slate-100`}>
                {data.invoices.map((i) => {
                  const [label, tone] = invoiceBadge(i);
                  return (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <div className="min-w-0">
                        <p className="font-medium text-charcoal">{monthName(i.periodStart)}</p>
                        <p className="text-xs text-slate-600">
                          {i.billableStudents} students × {formatPaise(i.ratePaise)} · due {dayLabel(i.dueOn)}
                          {i.paidAt ? ` · paid ${dayLabel(i.paidAt.slice(0, 10))}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono tabular-nums text-charcoal">{formatPaise(i.amountPaise)}</span>
                        <Badge tone={tone}>{label}</Badge>
                        <Button size="sm" onClick={() => setOpenId(i.id)} aria-label={`Details for ${monthName(i.periodStart)}`}>
                          Details
                        </Button>
                        {i.status === "DUE" && data.onlinePaymentsEnabled ? (
                          <Button size="sm" variant="primary" loading={pay.isPending || verify.isPending} onClick={() => void payNow(i)} aria-label={`Pay ${monthName(i.periodStart)}`}>
                            Pay now
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      ) : null}

      {openId ? <InvoiceDetails messId={messId} id={openId} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}

function InvoiceDetails({ messId, id, onClose }: { messId: string; id: string; onClose: () => void }) {
  const invoice = usePlatformInvoice(messId, id);
  return (
    <Modal title="Invoice details" onClose={onClose}>
      {invoice.isPending ? (
        <ListSkeleton label="Loading…" rows={2} />
      ) : invoice.isError ? (
        <Failed error={invoice.error} retry={() => void invoice.refetch()} title="Could not load the invoice" />
      ) : (
        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-2 gap-2">
            <dt className="text-slate-600">Period</dt>
            <dd>{dayLabel(invoice.data.periodStart)} to {dayLabel(invoice.data.periodEnd)}</dd>
            <dt className="text-slate-600">Billable students</dt>
            <dd>{invoice.data.billableStudents}</dd>
            <dt className="text-slate-600">Rate</dt>
            <dd>{formatPaise(invoice.data.ratePaise)} per student</dd>
            <dt className="text-slate-600">Amount</dt>
            <dd className="font-mono tabular-nums">{formatPaise(invoice.data.amountPaise)}</dd>
          </dl>
          <div>
            <h3 className="font-medium text-charcoal">Payment attempts</h3>
            {invoice.data.payments.length === 0 ? (
              <p className="text-slate-600">None yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {invoice.data.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                    <span>{dayLabel(p.paidAt.slice(0, 10))} · {p.method}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-mono tabular-nums">{formatPaise(p.amountPaise)}</span>
                      <Badge tone={ATTEMPT[p.status]?.[1] ?? "neutral"}>{ATTEMPT[p.status]?.[0] ?? p.status}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
