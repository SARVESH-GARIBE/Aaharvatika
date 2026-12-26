import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { LogoMark } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { buttonClass, cardClass } from "../../components/ui/styles";
import { formatPaise } from "../../features/billing/money";
import { QrCode } from "../../features/meals/QrCode";
import { getPublicBill } from "../../features/upi/upi.api";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

const METHODS: Record<string, string> = { CASH: "Cash", UPI: "UPI", BANK_TRANSFER: "Bank transfer", OTHER: "Other" };

/**
 * A student's outstanding bill, opened from the link their messwala sent (/pay#<token>). No account. It shows the QR
 * to pay the mess directly; it cannot know whether a payment was made, and does not ask.
 */
export function BillPage() {
  const token = useLocation().hash.replace(/^#/, "");
  const bill = useQuery({ queryKey: ["public-bill", token], queryFn: ({ signal }) => getPublicBill(token, signal), enabled: token !== "", gcTime: 0 });
  const invalid = token === "" || (bill.error instanceof ApiError && (bill.error.status === 404 || bill.error.status === 400));

  return (
    <main className="mx-auto min-h-screen max-w-md space-y-5 px-4 py-6">
      <header className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold uppercase tracking-wider text-brand-700">{bill.data?.messName ?? "Aaharvatika"}</p>
          <h1 className="text-xl font-semibold text-charcoal">Mess bill</h1>
        </div>
      </header>

      {invalid ? (
        <Alert tone="info" title="This bill link is not active">
          It may have expired or been replaced. Ask your mess for a new one.
        </Alert>
      ) : bill.isPending ? (
        <ListSkeleton label="Loading your bill…" rows={3} />
      ) : bill.isError ? (
        <div className="space-y-3">
          <Alert tone="error" title="Could not load your bill">
            {describeError(bill.error).message}
          </Alert>
          <Button onClick={() => void bill.refetch()}>Try again</Button>
        </div>
      ) : (
        <section aria-label="Bill" className={`${cardClass} space-y-4 p-5 text-center`}>
          <div>
            <p className="text-sm text-slate-600">{bill.data.studentName}</p>
            <p className="text-sm text-slate-600">Amount due</p>
            <p className="font-mono text-3xl font-semibold tabular-nums text-charcoal">{formatPaise(Math.max(bill.data.duePaise, 0))}</p>
          </div>
          {bill.data.duePaise <= 0 ? (
            <p className="text-sm text-slate-700">You have nothing to pay right now.</p>
          ) : !bill.data.payment ? (
            <p className="text-sm text-slate-700">Your mess has not set up UPI payments yet. Please pay them another way.</p>
          ) : (
            <>
              <QrCode rows={bill.data.payment.qr.rows} label={`UPI QR code to pay ${formatPaise(bill.data.duePaise)}`} className="mx-auto size-64 rounded-lg" />
              <p className="text-sm text-slate-700">Scan with Google Pay, PhonePe, Paytm or any UPI app.</p>
              <a href={bill.data.payment.uri} className={`${buttonClass("primary")} w-full sm:hidden`}>
                Open in a UPI app
              </a>
              <p className="text-xs text-slate-600">
                Pays <span className="font-medium break-all text-charcoal">{bill.data.payment.upiId}</span> directly. Check the name and amount in your app before you pay.
              </p>
              <p className="text-xs text-slate-500">This page does not update as soon as you pay. Your mess marks the bill paid after the money reaches them.</p>
            </>
          )}
        </section>
      )}

      {bill.data && bill.data.recentPayments.length > 0 ? (
        <section aria-label="Payment history" className={`${cardClass} space-y-3 p-5`}>
          <h2 className="text-sm font-semibold text-charcoal">Payments your mess has recorded</h2>
          <ul className="divide-y divide-slate-100">
            {bill.data.recentPayments.map((p, i) => (
              <li key={`${p.receivedOn}-${i}`} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="text-slate-700">
                  {p.receivedOn} · {METHODS[p.method] ?? "Payment"}
                  {p.reversed ? <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Cancelled</span> : null}
                </span>
                <span className={`font-mono tabular-nums ${p.reversed ? "text-slate-400 line-through" : "text-charcoal"}`}>{formatPaise(p.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
