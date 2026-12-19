import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { formatPaise } from "../billing/money";
import { QrCode } from "../meals/QrCode";
import { createBillLink, getStudentBillQr } from "./upi.api";

/** One student's bill as a UPI QR, to show in person, and a link to send them. */
export function BillQrDialog({ messId, memberId, onClose }: { messId: string; memberId: string; onClose: () => void }) {
  const bill = useQuery({ queryKey: ["mess", messId, "upi", "bill", memberId], queryFn: ({ signal }) => getStudentBillQr(messId, memberId, signal), gcTime: 0 });
  const link = useMutation({ mutationFn: () => createBillLink(messId, memberId) });
  const url = link.data ? `${window.location.origin}/pay#${link.data.token}` : null;

  return (
    <Modal title="UPI payment" onClose={onClose}>
      {bill.isPending ? (
        <ListSkeleton label="Preparing the QR code…" rows={2} />
      ) : bill.isError ? (
        <Alert tone="error">{describeError(bill.error).message}</Alert>
      ) : bill.data.duePaise <= 0 ? (
        <p className="text-sm text-slate-700">{bill.data.studentName} has nothing due.</p>
      ) : !bill.data.payment ? (
        <p className="text-sm text-slate-700">
          Add your UPI ID first, in{" "}
          <Link to={`/m/${encodeURIComponent(messId)}/profile`} className={linkClass}>
            Profile &amp; Settings
          </Link>
          .
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <p className="text-sm text-slate-600">{bill.data.studentName}</p>
            <p className="font-mono text-2xl font-semibold tabular-nums">{formatPaise(bill.data.duePaise)}</p>
            <QrCode rows={bill.data.payment.qr.rows} label={`UPI QR code to pay ${formatPaise(bill.data.duePaise)}`} className="size-56 rounded-lg" />
            <p className="text-xs break-all text-slate-600">Paid to {bill.data.payment.upiId}</p>
          </div>
          <p className="text-xs text-slate-600">The bill is not marked paid by itself. When the money is in your account, use Record payment.</p>
          {url ? (
            <label className={labelClass}>
              Link for {bill.data.studentName} (works for 30 days, shown once)
              <input readOnly value={url} className={inputClass} onFocus={(e) => e.target.select()} />
            </label>
          ) : null}
          {link.isError ? <Alert tone="error">{describeError(link.error).message}</Alert> : null}
          {url ? (
            <Button variant="primary" onClick={() => void navigator.clipboard?.writeText(url)}>
              Copy link
            </Button>
          ) : (
            <>
              <Button loading={link.isPending} onClick={() => link.mutate()}>
                Create link for the student
              </Button>
              <p className="text-xs text-slate-500">Creating a link turns off any link you sent this student before.</p>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
