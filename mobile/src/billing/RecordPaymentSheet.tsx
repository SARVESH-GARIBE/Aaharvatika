import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { recordPaymentRequestSchema, type PaymentMethod, type PaymentScanResponse, type PaymentView } from "@aaharvatika/shared";
import { formatDay, formatPaise } from "../lib/format";
import { parseRupees } from "../lib/money";
import { Body, Button, Chip, Field, Sheet } from "../ui/components";
import { PaymentProofCamera } from "./PaymentProofCamera";
import { colors } from "../ui/theme";
import { checkPayment, recordPayment } from "./billing.api";
import { useBillingMutation } from "./billing.queries";
import { describeBillingError } from "./errors";
import { useIdempotencyKey } from "./idempotency";
import { METHODS, METHOD_LABEL } from "./view";
import { useMutation } from "@tanstack/react-query";

interface Props {
  messId: string;
  memberId: string;
  studentName: string;
  businessDate: string | undefined;
  onClose: () => void;
  onDone: (message: string) => void;
}

/**
 * Record money the student has already paid the messwala (cash, UPI to the messwala's own account, …). Order:
 * validate → look for a possible duplicate (a warning only) → record with an Idempotency-Key that stays the same
 * for the same request, so a double tap or a retry after a lost response can never post the money twice.
 */
const SCAN_TITLES = { UNREADABLE_IMAGE: "The picture could not be read", NO_PAYMENT_DETAILS: "No payment details found", SERVICE_ERROR: "Reading is not available right now" } as const;

export function RecordPaymentSheet({ messId, memberId, studentName, businessDate, onClose, onDone }: Props) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [reference, setReference] = useState("");
  const [receivedOn, setReceivedOn] = useState(businessDate ?? "");
  // The mess's today may arrive after the sheet opens; fill the date in once, unless the owner has already typed one.
  useEffect(() => {
    if (businessDate) setReceivedOn((current) => current || businessDate);
  }, [businessDate]);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [matches, setMatches] = useState<PaymentView[] | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [scanned, setScanned] = useState<PaymentScanResponse | null>(null);
  const idem = useIdempotencyKey();
  const busy = useRef(false);
  const check = useMutation({ mutationFn: (body: Parameters<typeof checkPayment>[2]) => checkPayment(messId, memberId, body) });
  const record = useBillingMutation(messId, (v: { body: Parameters<typeof recordPayment>[2]; key: string }) => recordPayment(messId, memberId, v.body, v.key));
  const pending = check.isPending || record.isPending;

  const edited = () => {
    setMatches(null);
    check.reset();
    record.reset();
  };

  /** A picture only FILLS the form. The owner checks it and records the payment as usual (duplicate check included). */
  function applyScan(r: PaymentScanResponse) {
    setCapturing(false);
    setScanned(r);
    edited();
    if (r.draft.amountPaise !== null) setAmount(`${Math.trunc(r.draft.amountPaise / 100)}.${String(r.draft.amountPaise % 100).padStart(2, "0")}`);
    if (r.draft.method) setMethod(r.draft.method);
    if (r.draft.reference) setReference(r.draft.reference);
    if (r.draft.receivedOn && businessDate && r.draft.receivedOn <= businessDate) setReceivedOn(r.draft.receivedOn);
  }

  function parsed() {
    const amountPaise = parseRupees(amount);
    const r = recordPaymentRequestSchema.safeParse({ amountPaise: amountPaise ?? -1, method, reference, receivedOn });
    const issue = (path: string) => (r.success ? null : (r.error.issues.find((i) => i.path[0] === path)?.message ?? null));
    setErrors({
      amount: amountPaise === null ? "Enter an amount in rupees, e.g. 2500 or 2500.50" : issue("amountPaise"),
      reference: issue("reference"),
      receivedOn: issue("receivedOn"),
    });
    return amountPaise !== null && r.success ? r.data : null;
  }

  function save(body: NonNullable<ReturnType<typeof parsed>>) {
    const key = idem.keyFor({ memberId, ...body });
    record.mutate(
      { body, key },
      {
        onSuccess: (r) => {
          idem.reset();
          busy.current = false;
          onDone(r.payment.possibleDuplicateOf ? `Payment of ${formatPaise(r.payment.amountPaise)} recorded and flagged as a possible duplicate.` : `Payment of ${formatPaise(r.payment.amountPaise)} recorded.`);
        },
        onError: () => {
          busy.current = false;
        },
      },
    );
  }

  function submit() {
    if (busy.current || pending) return; // a second tap while the first is still going does nothing
    const body = parsed();
    if (!body) return;
    busy.current = true;
    if (matches !== null) return save(body);
    check.mutate(
      { amountPaise: body.amountPaise, method: body.method, reference: body.reference },
      {
        onSuccess: (r) => {
          if (r.matches.length === 0) save(body);
          else {
            setMatches(r.matches);
            busy.current = false;
          }
        },
        onError: () => {
          busy.current = false;
        },
      },
    );
  }

  const error = record.error ?? check.error;
  const described = error ? describeBillingError(error) : null;

  return (
    <Sheet title={`Record payment — ${studentName}`} onClose={pending ? () => undefined : onClose}>
      {capturing ? <PaymentProofCamera messId={messId} onResult={applyScan} onCancel={() => setCapturing(false)} /> : null}
      {!capturing ? <Button label="Scan payment proof" variant="secondary" onPress={() => setCapturing(true)} disabled={pending} /> : null}
      {scanned && !capturing ? (
        <View style={{ backgroundColor: scanned.status === "FAILED" ? "#fbe9e7" : "#fbf0dc", borderRadius: 12, padding: 12, gap: 4 }}>
          <Text style={{ fontWeight: "700", color: scanned.status === "FAILED" ? colors.danger : colors.warning700 }}>{scanned.status === "FAILED" ? SCAN_TITLES[scanned.reason ?? "NO_PAYMENT_DETAILS"] : "Check what was read"}</Text>
          <Text style={{ fontSize: 13, color: colors.charcoal }}>{scanned.status === "FAILED" ? "Enter the payment by hand." : "The form was filled from the picture. Nothing is recorded until you press Record payment."}</Text>
          {scanned.warnings.map((w) => <Text key={w} style={{ fontSize: 13, color: colors.charcoal }}>{`• ${w}`}</Text>)}
        </View>
      ) : null}
      {capturing ? null : (<>
      <Field label="Amount (₹)" keyboardType="decimal-pad" value={amount} onChangeText={(v) => (setAmount(v), edited())} error={errors["amount"] ?? null} placeholder="2500" />
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: colors.charcoal }}>Method</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {METHODS.map((m) => (
            <Chip key={m.value} label={m.label} on={method === m.value} accessibilityLabel={`Method ${m.label}`} onPress={() => (setMethod(m.value), edited())} />
          ))}
        </View>
      </View>
      <Field label="Reference (optional)" value={reference} onChangeText={(v) => (setReference(v), edited())} error={errors["reference"] ?? null} hint="UPI transaction id, cheque number… Never a password or PIN." autoCapitalize="none" />
      <Field label="Received on (YYYY-MM-DD)" value={receivedOn} onChangeText={setReceivedOn} error={errors["receivedOn"] ?? null} hint="Not in the future." autoCapitalize="none" keyboardType="numbers-and-punctuation" />

      {matches && matches.length > 0 ? (
        <View style={{ backgroundColor: "#fbf0dc", borderRadius: 12, padding: 12, gap: 4 }}>
          <Text style={{ fontWeight: "700", color: colors.warning700 }}>This may be a duplicate</Text>
          <Text style={{ fontSize: 13, color: colors.charcoal }}>A similar payment was already recorded for {studentName}:</Text>
          {matches.map((m) => (
            <Text key={m.id} style={{ fontSize: 13, color: colors.charcoal }}>{`• ${formatPaise(m.amountPaise)} · ${METHOD_LABEL[m.method]}${m.reference ? ` · ${m.reference}` : ""} · ${formatDay(m.receivedOn)}`}</Text>
          ))}
          <Text style={{ fontSize: 12, color: colors.muted }}>If this is a separate payment, record it anyway. It will be linked to the earlier one as a possible duplicate.</Text>
        </View>
      ) : null}

      {described ? <Body tone="error">{described.message}</Body> : null}
      {described?.requestId ? <Text style={{ fontSize: 12, color: colors.muted }}>Reference: {described.requestId}</Text> : null}
      <Button label={matches && matches.length > 0 ? "Record anyway" : "Record payment"} onPress={submit} busy={pending} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={pending} />
      </>)}
    </Sheet>
  );
}
