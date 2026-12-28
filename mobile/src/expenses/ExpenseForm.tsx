import { useState } from "react";
import { Text, View } from "react-native";
import { ApiError } from "../api/client";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_CURRENCIES,
  EXPENSE_PAYMENT_LABELS,
  EXPENSE_PAYMENT_METHODS,
  type CreateExpenseRequest,
  type ReceiptField,
} from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatPaise } from "../lib/format";
import { Body, Button, Card, Chip, Field } from "../ui/components";
import { colors, space } from "../ui/theme";
import { buildRequest, lineTotal, parseAmount, totalsDisagree, type ExpenseForm as Form, type FormErrors, type LineForm } from "./view";

const row = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
const emptyLine = (): LineForm => ({ name: "", quantity: "", unitPrice: "", amount: "" });

/**
 * The expense form, for a new expense, a correction, and the review of a receipt reading. Whatever starts it, nothing is
 * saved until the person presses the Save button: a reading only fills the boxes in, and every value it was unsure of
 * says so under its box. The two questions the server can ask (a possible duplicate, items that do not add up) are asked
 * here, in words, and only the person's answer lets the save go through.
 */
export function ExpenseForm({
  initial,
  notes = {},
  receiptId = null,
  saveLabel,
  onSave,
  onCancel,
}: {
  initial: Form;
  /** Per-field remarks from a receipt reading ("Please check it"), shown under the box. */
  notes?: Partial<Record<ReceiptField, string>>;
  receiptId?: string | null;
  saveLabel: string;
  /** Sends the request; resolves when saved. Throws ApiError on a refusal. */
  onSave: (request: CreateExpenseRequest) => Promise<void>;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState<Form>(initial);
  const [errors, setErrors] = useState<FormErrors>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [more, setMore] = useState(Boolean(initial.invoiceNumber || initial.gstin || initial.currency !== "INR"));
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setProblem(null);
  };
  const setLine = (i: number, patch: Partial<LineForm>) => set("lines", form.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const disagree = totalsDisagree(form);

  async function save(allowDuplicate = false) {
    const built = buildRequest(form, { acknowledgeTotalMismatch: acknowledged, allowDuplicate, receiptId });
    if (!built.ok) {
      setErrors(built.errors);
      setProblem("Some values need your attention. They are marked below.");
      return;
    }
    setErrors({});
    if (disagree && !acknowledged) {
      setProblem("The items and tax do not add up to the total. Fix them, or confirm the total is right.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await onSave(built.request);
    } catch (err) {
      if (err instanceof ApiError && err.code === "POSSIBLE_DUPLICATE") setDuplicate(true);
      else if (err instanceof ApiError && err.code === "TOTAL_MISMATCH") setProblem("The items and tax do not add up to the total. Fix them, or confirm the total is right.");
      else setProblem(describeError(err).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: space.md }}>
      <Field label="Paid to" value={form.vendor} onChangeText={(v) => set("vendor", v)} error={errors.vendor ?? null} hint={notes.vendor ?? undefined} maxLength={120} />
      <Field label="Date (YYYY-MM-DD)" value={form.spentOn} onChangeText={(v) => set("spentOn", v)} error={errors.spentOn ?? null} hint={notes.spentOn ?? undefined} keyboardType="numbers-and-punctuation" maxLength={10} autoCapitalize="none" />
      <Field label="Total amount" value={form.total} onChangeText={(v) => set("total", v)} error={errors.total ?? null} hint={notes.totalPaise ?? undefined} keyboardType="decimal-pad" />
      <Text style={s.label}>Category</Text>
      <View style={row}>
        {EXPENSE_CATEGORIES.map((c) => (
          <Chip key={c} label={EXPENSE_CATEGORY_LABELS[c]} on={form.category === c} accessibilityLabel={`Category ${EXPENSE_CATEGORY_LABELS[c]}`} onPress={() => set("category", c)} />
        ))}
      </View>
      <Text style={s.label}>Paid by</Text>
      <View style={row}>
        {EXPENSE_PAYMENT_METHODS.map((m) => (
          <Chip key={m} label={EXPENSE_PAYMENT_LABELS[m]} on={form.paymentMethod === m} accessibilityLabel={`Paid by ${EXPENSE_PAYMENT_LABELS[m]}`} onPress={() => set("paymentMethod", m)} />
        ))}
      </View>
      {notes.paymentMethod ? <Text style={s.note}>{notes.paymentMethod}</Text> : null}

      <Card title="Items">
        {form.lines.length === 0 ? <Body tone="muted">No items listed. Add them if you want them in the record, or save just the total.</Body> : null}
        {notes.lines ? <Text style={s.note}>{notes.lines}</Text> : null}
        {form.lines.map((l, i) => (
          <View key={l.id ?? i} style={s.line}>
            <Field label={`Item ${i + 1}`} value={l.name} onChangeText={(v) => setLine(i, { name: v })} error={errors.line?.[i] ?? null} maxLength={120} />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Field label={`Item ${i + 1} quantity`} value={l.quantity} onChangeText={(v) => setLine(i, { quantity: v })} keyboardType="decimal-pad" />
              </View>
              <View style={{ flex: 1 }}>
                <Field label={`Item ${i + 1} price each`} value={l.unitPrice} onChangeText={(v) => setLine(i, { unitPrice: v })} keyboardType="decimal-pad" />
              </View>
              <View style={{ flex: 1 }}>
                <Field label={`Item ${i + 1} amount`} value={l.amount} onChangeText={(v) => setLine(i, { amount: v })} keyboardType="decimal-pad" />
              </View>
            </View>
            <Button label={`Remove item ${i + 1}`} variant="secondary" onPress={() => set("lines", form.lines.filter((_, k) => k !== i))} />
          </View>
        ))}
        {errors.lines ? <Body tone="error">{errors.lines}</Body> : null}
        <Button label="Add an item" variant="secondary" onPress={() => set("lines", [...form.lines, emptyLine()])} />
        {form.lines.length > 0 ? <Text style={s.note}>{`Items add up to ${formatPaise(lineTotal(form))}${parseAmount(form.tax) ? ` plus ${formatPaise(parseAmount(form.tax) ?? 0)} tax` : ""}.`}</Text> : null}
      </Card>
      <Field label="Tax (if any)" value={form.tax} onChangeText={(v) => set("tax", v)} error={errors.tax ?? null} hint={notes.taxPaise ?? undefined} keyboardType="decimal-pad" />
      <Field label="Notes" value={form.notes} onChangeText={(v) => set("notes", v)} maxLength={500} multiline />

      {more ? (
        <Card title="More details">
          <Field label="Bill number" value={form.invoiceNumber} onChangeText={(v) => set("invoiceNumber", v)} error={errors.invoiceNumber ?? null} hint={notes.invoiceNumber ?? undefined} maxLength={40} />
          <Field label="Supplier's GSTIN" value={form.gstin} onChangeText={(v) => set("gstin", v)} error={errors.gstin ?? null} hint={notes.gstin ?? undefined} autoCapitalize="characters" maxLength={15} />
          <Text style={s.label}>Currency</Text>
          <View style={row}>
            {EXPENSE_CURRENCIES.map((c) => (
              <Chip key={c} label={c} on={form.currency === c} accessibilityLabel={`Currency ${c}`} onPress={() => set("currency", c)} />
            ))}
          </View>
          {notes.currency ? <Text style={s.note}>{notes.currency}</Text> : null}
        </Card>
      ) : (
        <Button label="More details (bill number, GSTIN, currency)" variant="secondary" onPress={() => setMore(true)} />
      )}

      {receiptId ? <Body tone="muted">The receipt photo will be saved with this expense.</Body> : null}

      {disagree ? (
        <Card title="The items do not add up">
          <Body>{`The items${parseAmount(form.tax) ? " and tax" : ""} come to ${formatPaise(lineTotal(form) + (parseAmount(form.tax) ?? 0))}, but the total is ${formatPaise(parseAmount(form.total) ?? 0)}.`}</Body>
          <Chip label="The total on the bill is right" on={acknowledged} accessibilityLabel="The total on the bill is right" onPress={() => setAcknowledged((v) => !v)} />
        </Card>
      ) : null}

      {duplicate ? (
        <Card title="This may already be saved">
          <Body>An expense with the same vendor, date and total (or the same receipt photo) is already in your records. Save this one only if it is a different expense.</Body>
          <Button label="Save anyway" onPress={() => void save(true)} busy={busy} />
          <Button label="Do not save" variant="secondary" onPress={() => setDuplicate(false)} disabled={busy} />
        </Card>
      ) : null}

      {problem ? <Body tone="error">{problem}</Body> : null}
      <Button label={saveLabel} onPress={() => void save(false)} busy={busy} disabled={duplicate} />
      {onCancel ? <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} /> : null}
    </View>
  );
}

const s = {
  label: { fontSize: 13, fontWeight: "600", color: colors.charcoal } as const,
  note: { fontSize: 12, color: colors.warning700 } as const,
  line: { gap: 8, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 } as const,
};
