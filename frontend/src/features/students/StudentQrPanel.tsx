import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { cardClass } from "../../components/ui/styles";
import { describeError } from "../../lib/errors";
import { QrCode } from "../meals/QrCode";
import { downloadQrImage } from "./qr-image";
import { getStudentQr, reissueStudentQr } from "./student-qr.api";

/**
 * The student's permanent QR code. Loaded only when asked for: it is a credential, so it is not on screen (or kept
 * in the query cache after leaving) just because the student page is open.
 */
export function StudentQrPanel({ messId, studentId, studentName }: { messId: string; studentId: string; studentName: string }) {
  const qc = useQueryClient();
  const key = ["mess", messId, "student-qr", studentId] as const;
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const qr = useQuery({ queryKey: key, queryFn: ({ signal }) => getStudentQr(messId, studentId, signal), enabled: shown, gcTime: 0, staleTime: Infinity });
  const reissue = useMutation({
    mutationFn: () => reissueStudentQr(messId, studentId),
    onSuccess: (data) => {
      qc.setQueryData(key, data);
      setConfirming(false);
    },
  });

  return (
    <section aria-labelledby="student-qr-heading" className={`${cardClass} p-4`}>
      <h2 id="student-qr-heading" className="mb-2 text-sm font-semibold">
        QR code
      </h2>
      {!shown ? (
        <Button size="sm" onClick={() => setShown(true)}>
          Show QR code
        </Button>
      ) : qr.isPending ? (
        <p className="text-sm text-slate-600">Loading QR code…</p>
      ) : qr.isError ? (
        <div className="text-sm text-red-800">
          <p>Could not load the QR code. {describeError(qr.error).message}</p>
          <Button className="mt-2" size="sm" onClick={() => void qr.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 text-center">
          <p className="text-lg font-semibold text-charcoal">{qr.data.studentName}</p>
          <QrCode rows={qr.data.qr.rows} label={`QR code for ${qr.data.studentName}`} />
          <p className="text-sm text-slate-600">The same code every day. Anyone holding a copy can use it.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" variant="primary" onClick={() => downloadQrImage(qr.data.qr.rows, qr.data.studentName)}>
              Download
            </Button>
            <Button size="sm" onClick={() => setConfirming(true)}>
              New code
            </Button>
            <Button size="sm" onClick={() => setShown(false)}>
              Hide
            </Button>
          </div>
        </div>
      )}
      {confirming ? (
        <ConfirmDialog
          title={`Make a new QR code for ${studentName}?`}
          confirmLabel="Make new code"
          tone="danger"
          pending={reissue.isPending}
          error={reissue.error}
          onCancel={() => {
            setConfirming(false);
            reissue.reset();
          }}
          onConfirm={() => reissue.mutate()}
        >
          <p>Use this if the code was lost or shared. The old code stops working immediately, so send the student the new one.</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
