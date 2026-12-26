import {
  ledgerAdjustmentRequestSchema,
  PAYMENT_METHODS,
  recordPaymentRequestSchema,
  recordRefundRequestSchema,
  reverseEntryRequestSchema,
  type AccountDetailResponse,
  type LedgerEntryView,
  type PaymentMethod,
  type PaymentScanResponse,
  type PaymentView,
} from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import * as billingApi from "./billing.api";
import { useBillingMutation, useIdempotencyKey } from "./billing.queries";
import { formatPaise, paiseToInput, parseRupees } from "./money";
import { ScanDocumentButtons } from "../scan/ScanDocumentButtons";
import { Amount, ENTRY_LABEL, FormDialog, Select, TextArea, TextInput, formatDay } from "./ui";

const METHOD_LABEL: Record<PaymentMethod, string> = { CASH: "Cash", UPI: "UPI", BANK_TRANSFER: "Bank transfer", OTHER: "Other" };
export const methodLabel = (m: PaymentMethod) => METHOD_LABEL[m];
const methodOptions = PAYMENT_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] }));
const firstIssue = (r: { success: boolean; error?: { issues: Array<{ message: string; path: PropertyKey[] }> } }, field: string) =>
  r.success ? null : (r.error?.issues.find((i) => i.path[0] === field)?.message ?? null);

interface Common {
  messId: string;
  memberId: string;
  studentName: string;
  businessDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}

/**
 * A payment received. Possible duplicates are checked first and shown as a WARNING: the messwala can always record
 * the payment anyway (the server flags it, never refuses it). The Idempotency-Key stays the same for the same
 * details, so a retry after a lost response cannot record it twice.
 */
export function RecordPaymentDialog({ messId, memberId, studentName, businessDate, onClose, onDone }: Common) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [reference, setReference] = useState("");
  const [receivedOn, setReceivedOn] = useState(businessDate);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [matches, setMatches] = useState<PaymentView[] | null>(null);
  const [scanned, setScanned] = useState<PaymentScanResponse | null>(null);
  const idem = useIdempotencyKey();
  /** A picture only FILLS the form. The messwala checks it and records the payment as usual (duplicate check included). */
  function applyScan(r: PaymentScanResponse) {
    setScanned(r);
    setMatches(null);
    if (r.draft.amountPaise !== null) setAmount(paiseToInput(r.draft.amountPaise));
    if (r.draft.method) setMethod(r.draft.method);
    if (r.draft.reference) setReference(r.draft.reference);
    if (r.draft.receivedOn && r.draft.receivedOn <= businessDate) setReceivedOn(r.draft.receivedOn);
  }
  const check = useBillingMutation(messId, (body: { amountPaise: number; method: PaymentMethod; reference: string | null }) => billingApi.checkPayment(messId, memberId, body));
  const record = useBillingMutation(messId, (v: { body: { amountPaise: number; method: PaymentMethod; reference: string | null; receivedOn: string }; key: string }) =>
    billingApi.recordPayment(messId, memberId, v.body, v.key),
  );

  function parsed() {
    const amountPaise = parseRupees(amount);
    const r = recordPaymentRequestSchema.safeParse({ amountPaise: amountPaise ?? -1, method, reference, receivedOn });
    const next = {
      amount: amountPaise === null ? "Enter an amount in rupees, e.g. 2500 or 2500.50" : firstIssue(r, "amountPaise"),
      reference: firstIssue(r, "reference"),
      receivedOn: firstIssue(r, "receivedOn"),
    };
    setErrors(next);
    return amountPaise !== null && r.success ? r.data : null;
  }

  function submit() {
    const body = parsed();
    if (!body) return;
    if (matches === null) {
      // First the duplicate check (a warning only); then the messwala confirms.
      check.mutate(
        { amountPaise: body.amountPaise, method: body.method, reference: body.reference },
        {
          onSuccess: (r) => {
            if (r.matches.length === 0) save(body);
            else setMatches(r.matches);
          },
        },
      );
      return;
    }
    save(body);
  }

  function save(body: { amountPaise: number; method: PaymentMethod; reference: string | null; receivedOn: string }) {
    const key = idem.keyFor({ memberId, ...body });
    record.mutate(
      { body, key },
      {
        onSuccess: (r) => {
          idem.reset();
          onDone(
            r.payment.possibleDuplicateOf
              ? `Payment of ${formatPaise(r.payment.amountPaise)} recorded and flagged as a possible duplicate.`
              : `Payment of ${formatPaise(r.payment.amountPaise)} recorded.`,
          );
        },
      },
    );
  }

  const changed = () => setMatches(null);
  return (
    <FormDialog
      title={`Record a payment — ${studentName}`}
      onClose={onClose}
      pending={check.isPending || record.isPending}
      error={record.error ?? check.error}
      submitLabel={matches && matches.length > 0 ? "Record anyway" : "Record payment"}
      onSubmit={submit}
    >
      <ScanDocumentButtons label="the payment" read={(photo) => billingApi.scanPaymentProof(messId, photo)} onRead={applyScan} />
      {scanned ? (
        <Alert tone={scanned.status === "FAILED" ? "error" : scanned.status === "OK" && scanned.warnings.length === 0 ? "info" : "warning"} title={scanned.status === "FAILED" ? scanFailureTitle(scanned.reason) : "Check what was read"}>
          <p>{scanned.status === "FAILED" ? "Enter the payment by hand." : "The form was filled from the picture. Nothing is recorded until you press the button below."}</p>
          {scanned.warnings.length > 0 ? <ul className="mt-1 list-disc pl-5">{scanned.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
        </Alert>
      ) : null}
      <TextInput label="Amount (₹)" inputMode="decimal" value={amount} onChange={(v) => (setAmount(v), changed())} error={errors["amount"]} placeholder="2500.00" />
      <Select label="Method" value={method} onChange={(v) => (setMethod(v as PaymentMethod), changed())} options={methodOptions} />
      <TextInput label="Reference (optional)" value={reference} onChange={(v) => (setReference(v), changed())} error={errors["reference"]} hint="UPI transaction id, cheque number… Never a password or PIN." />
      <TextInput label="Received on" type="date" value={receivedOn} onChange={setReceivedOn} error={errors["receivedOn"]} hint="Not in the future." />
      {matches && matches.length > 0 ? (
        <Alert tone="warning" title="This may be a duplicate">
          <p>A similar payment was already recorded for {studentName}:</p>
          <ul className="mt-1 list-disc pl-5">
            {matches.map((m) => (
              <li key={m.id}>
                {formatPaise(m.amountPaise)} · {methodLabel(m.method)}
                {m.reference ? ` · ${m.reference}` : ""} · received {formatDay(m.receivedOn, "short")}
              </li>
            ))}
          </ul>
          <p className="mt-1">If this is a separate payment, record it anyway — it will be linked to the earlier one as a possible duplicate.</p>
        </Alert>
      ) : null}
    </FormDialog>
  );
}

const SCAN_TITLES = { UNREADABLE_IMAGE: "The picture could not be read", NO_PAYMENT_DETAILS: "No payment details found", SERVICE_ERROR: "Reading is not available right now" } as const;
const scanFailureTitle = (reason: keyof typeof SCAN_TITLES | undefined) => (reason ? SCAN_TITLES[reason] : "Nothing could be read");

/** Money paid back against one received payment; the server caps it at what is still refundable. */
export function RefundDialog({ messId, memberId, studentName, businessDate, account, onClose, onDone }: Common & { account: AccountDetailResponse }) {
  const refundable = account.payments.filter((p) => p.refundablePaise > 0);
  const [paymentId, setPaymentId] = useState(refundable[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(businessDate);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const idem = useIdempotencyKey();
  const record = useBillingMutation(messId, (v: { body: Parameters<typeof billingApi.recordRefund>[2]; key: string }) => billingApi.recordRefund(messId, memberId, v.body, v.key));
  const payment = refundable.find((p) => p.id === paymentId);

  if (refundable.length === 0) {
    return (
      <FormDialog title={`Refund — ${studentName}`} onClose={onClose} pending={false} error={null} submitLabel="Record refund" onSubmit={onClose} submitDisabled>
        <Alert tone="info">Nothing can be refunded now. A refund needs a received payment that is not reversed, and the account must be in credit.</Alert>
      </FormDialog>
    );
  }

  function submit() {
    const amountPaise = parseRupees(amount);
    const r = recordRefundRequestSchema.safeParse({ paymentId, amountPaise: amountPaise ?? -1, method, reference, paidOn, reason });
    setErrors({
      amount: amountPaise === null ? "Enter an amount in rupees" : firstIssue(r, "amountPaise"),
      reason: firstIssue(r, "reason"),
      paidOn: firstIssue(r, "paidOn"),
      reference: firstIssue(r, "reference"),
    });
    if (amountPaise === null || !r.success) return;
    const key = idem.keyFor({ memberId, ...r.data });
    record.mutate(
      { body: r.data, key },
      {
        onSuccess: (res) => {
          idem.reset();
          onDone(`Refund of ${formatPaise(res.refund.amountPaise)} recorded.`);
        },
      },
    );
  }

  return (
    <FormDialog title={`Refund — ${studentName}`} onClose={onClose} pending={record.isPending} error={record.error} submitLabel="Record refund" onSubmit={submit}>
      <Select
        label="Against payment"
        value={paymentId}
        onChange={setPaymentId}
        options={refundable.map((p) => ({ value: p.id, label: `${formatPaise(p.amountPaise)} · ${methodLabel(p.method)} · ${formatDay(p.receivedOn, "short")}` }))}
        hint={payment ? <>At most {formatPaise(payment.refundablePaise)} can be refunded against this payment now (the server checks it again).</> : null}
      />
      <TextInput label="Amount (₹)" inputMode="decimal" value={amount} onChange={setAmount} error={errors["amount"]} />
      <Select label="Paid back by" value={method} onChange={(v) => setMethod(v as PaymentMethod)} options={methodOptions} />
      <TextInput label="Reference (optional)" value={reference} onChange={setReference} error={errors["reference"]} />
      <TextInput label="Paid on" type="date" value={paidOn} onChange={setPaidOn} error={errors["paidOn"]} />
      <TextArea label="Reason (required)" value={reason} onChange={setReason} error={errors["reason"]} hint="For example: “Left the mess; advance returned”. 3–300 characters." />
    </FormDialog>
  );
}

/** Reverses a payment, refund or manual adjustment exactly, once, with a reason. */
export function ReverseDialog({ messId, entry, onClose, onDone }: { messId: string; entry: LedgerEntryView; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const idem = useIdempotencyKey();
  const reverse = useBillingMutation(messId, (v: { reason: string; key: string }) => billingApi.reverseEntry(messId, entry.id, v.reason, v.key));
  return (
    <FormDialog
      title={`Reverse this ${ENTRY_LABEL[entry.type].toLowerCase()}?`}
      tone="danger"
      onClose={onClose}
      pending={reverse.isPending}
      error={reverse.error}
      submitLabel="Reverse entry"
      onSubmit={() => {
        const r = reverseEntryRequestSchema.safeParse({ reason });
        if (!r.success) {
          setError(r.error.issues[0]?.message ?? "Give a reason");
          return;
        }
        reverse.mutate(
          { reason: r.data.reason, key: idem.keyFor({ entryId: entry.id, ...r.data }) },
          {
            onSuccess: () => {
              idem.reset();
              onDone("Entry reversed.");
            },
          },
        );
      }}
    >
      <p>
        {ENTRY_LABEL[entry.type]} of <Amount paise={entry.amountPaise} signed /> posted {formatDay(entry.postedOn, "short")}.
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          A new entry of exactly <Amount paise={-entry.amountPaise} signed /> is added. Nothing is edited or deleted.
        </li>
        <li>An entry can be reversed only once. A payment with refunds needs its refunds reversed first.</li>
      </ul>
      <TextArea label="Reason (required)" value={reason} onChange={(v) => (setReason(v), setError(null))} error={error} hint="For example: “Cheque bounced”. 3–300 characters." />
    </FormDialog>
  );
}

/** A manual correction on the student's account (either direction) with a mandatory reason. */
export function LedgerAdjustmentDialog({ messId, memberId, studentName, onClose, onDone }: Omit<Common, "businessDate">) {
  const [direction, setDirection] = useState<"charge" | "credit">("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const idem = useIdempotencyKey();
  const save = useBillingMutation(messId, (v: { body: { amountPaise: number; reason: string }; key: string }) => billingApi.recordLedgerAdjustment(messId, memberId, v.body, v.key));
  return (
    <FormDialog
      title={`Ledger adjustment — ${studentName}`}
      onClose={onClose}
      pending={save.isPending}
      error={save.error}
      submitLabel="Record adjustment"
      onSubmit={() => {
        const paise = parseRupees(amount);
        const r = ledgerAdjustmentRequestSchema.safeParse({ amountPaise: paise === null ? 0 : direction === "credit" ? -paise : paise, reason });
        setErrors({ amount: paise === null ? "Enter an amount in rupees" : firstIssue(r, "amountPaise"), reason: firstIssue(r, "reason") });
        if (paise === null || !r.success) return;
        save.mutate(
          { body: r.data, key: idem.keyFor({ memberId, ...r.data }) },
          {
            onSuccess: () => {
              idem.reset();
              onDone("Adjustment recorded.");
            },
          },
        );
      }}
    >
      <Select
        label="Direction"
        value={direction}
        onChange={(v) => setDirection(v as "charge" | "credit")}
        options={[
          { value: "credit", label: "Credit — the student owes less" },
          { value: "charge", label: "Charge — the student owes more" },
        ]}
      />
      <TextInput label="Amount (₹)" inputMode="decimal" value={amount} onChange={setAmount} error={errors["amount"]} />
      <TextArea label="Reason (required)" value={reason} onChange={setReason} error={errors["reason"]} hint="Kept with the entry. 3–300 characters." />
    </FormDialog>
  );
}
