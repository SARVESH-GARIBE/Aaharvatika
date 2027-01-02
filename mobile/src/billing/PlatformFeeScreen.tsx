import type { PlatformInvoiceSummary } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, EmptyState, ErrorState, MessChips, Pill, Sheet, Splash } from "../ui/components";
import { Page } from "../ui/layout";
import * as api from "./setup.api";

const STATUS = { CURRENT: ["Up to date", "success"], PAYMENT_DUE: ["Payment due", "warning"], OVERDUE: ["Overdue", "danger"] } as const;
const badge = (i: PlatformInvoiceSummary) => (i.status === "PAID" ? (["Paid", "success"] as const) : i.status === "VOID" ? (["Void", "neutral"] as const) : i.overdue ? (["Overdue", "danger"] as const) : (["Due", "warning"] as const));

/** What this mess pays Aaharvatika. It is not a student charge. Paying happens on the website. */
export default function PlatformFeeScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const messId = active.messId;
  const [openId, setOpenId] = useState<string | null>(null);
  const billing = useQuery({ queryKey: ["mess", messId, "platform-billing"], queryFn: ({ signal }) => api.getPlatformBilling(messId, signal) });
  if (billing.isPending) return <Splash />;
  if (!billing.data) return <ErrorState title="Could not load the fee" message={describeError(billing.error).message} requestId={describeError(billing.error).requestId} onRetry={() => void billing.refetch()} />;
  const d = billing.data;
  return (
    <Page>
      <MessChips messes={messes} activeId={messId} onPick={setActiveId} />
      <Card title="Aaharvatika fee">
        <Pill text={STATUS[d.subscriptionStatus][0]} tone={STATUS[d.subscriptionStatus][1]} />
        <Body>{`Outstanding ${formatPaise(d.outstandingPaise)}`}</Body>
        <Body tone="muted">{`This month so far ${formatPaise(d.currentMonth.estimatedAmountPaise)}: ${d.currentMonth.billableStudents} student(s) × ${formatPaise(d.ratePaise)}. Invoiced after the month ends.`}</Body>
        {d.outstandingPaise > 0 ? <Body>Pay from the Aaharvatika website.</Body> : null}
      </Card>
      {d.invoices.length === 0 ? <EmptyState text="No invoices yet." /> : null}
      {d.invoices.map((i) => (
        <Card key={i.id} title={`${formatDay(i.periodStart)} · ${formatPaise(i.amountPaise)}`}>
          <Pill text={badge(i)[0]} tone={badge(i)[1]} />
          <Body tone="muted">{`${i.billableStudents} students × ${formatPaise(i.ratePaise)} · due ${formatDay(i.dueOn)}`}</Body>
          <Button label="Details" variant="secondary" onPress={() => setOpenId(i.id)} />
        </Card>
      ))}
      {openId ? <Invoice messId={messId} id={openId} onClose={() => setOpenId(null)} /> : null}
    </Page>
  );
}

function Invoice({ messId, id, onClose }: { messId: string; id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["mess", messId, "platform-invoice", id], queryFn: ({ signal }) => api.getPlatformInvoice(messId, id, signal) });
  return (
    <Sheet title="Invoice details" onClose={onClose}>
      {q.isPending ? <Body tone="muted">Loading…</Body> : null}
      {q.isError ? <Body tone="error">{describeError(q.error).message}</Body> : null}
      {q.data ? (
        <>
          <Body>{`${formatDay(q.data.periodStart)} to ${formatDay(q.data.periodEnd)} · ${formatPaise(q.data.amountPaise)}`}</Body>
          {q.data.payments.length === 0 ? <Body tone="muted">No payment attempts yet.</Body> : null}
          {q.data.payments.map((p) => (
            <Body key={p.id} tone="muted">{`${formatDay(p.paidAt)} · ${p.method} · ${formatPaise(p.amountPaise)} · ${p.status.toLowerCase().replace(/_/g, " ")}`}</Body>
          ))}
        </>
      ) : null}
      <Button label="Close" variant="secondary" onPress={onClose} />
    </Sheet>
  );
}
