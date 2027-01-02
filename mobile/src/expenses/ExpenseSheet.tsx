import { createExpenseSchema, EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, EXPENSE_CURRENCIES, EXPENSE_PAYMENT_LABELS, EXPENSE_PAYMENT_METHODS, type CreateExpenseRequest, type ExpenseDetailView } from "@aaharvatika/shared";
import { useState } from "react";
import { View } from "react-native";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";
import { localDate } from "../lib/id";
import { parseRupees } from "../lib/money";
import { Body, Button, Card, Chip, Field, SectionTitle, Sheet } from "../ui/components";
import { ChipRow } from "../ui/layout";
import { space } from "../ui/theme";

export type ExpensePayload = Omit<CreateExpenseRequest, "receiptId">;
interface Line {
  key: number;
  id?: string;
  name: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  stocked: boolean;
}
let nextKey = 0;
const money = (paise: number | null) => (paise === null ? "" : (paise / 100).toFixed(paise % 100 ? 2 : 0));

/** Add or correct one expense by hand. The same rules as the server are checked before anything is sent. */
export function ExpenseSheet({ initial, saving, error, submitLabel, onSubmit, onClose }: { initial?: ExpenseDetailView; saving: boolean; error: unknown; submitLabel: string; onSubmit: (payload: ExpensePayload) => void; onClose: () => void }) {
  const [v, setV] = useState({
    vendor: initial?.vendor ?? "",
    spentOn: initial?.spentOn ?? localDate(),
    category: initial?.category ?? ("GROCERY" as ExpensePayload["category"]),
    paymentMethod: initial?.paymentMethod ?? ("CASH" as ExpensePayload["paymentMethod"]),
    currency: initial?.currency ?? ("INR" as ExpensePayload["currency"]),
    total: money(initial?.totalPaise ?? null),
    tax: initial?.taxPaise ? money(initial.taxPaise) : "",
    notes: initial?.notes ?? "",
    invoiceNumber: initial?.invoiceNumber ?? "",
    gstin: initial?.gstin ?? "",
  });
  const [lines, setLines] = useState<Line[]>(() => (initial?.lines ?? []).map((l) => ({ key: ++nextKey, id: l.id, name: l.name, quantity: l.quantity ?? "", unitPrice: money(l.unitPricePaise), amount: money(l.amountPaise), stocked: l.stock !== null })));
  const [problems, setProblems] = useState<string[]>([]);
  const [ack, setAck] = useState({ mismatch: false, duplicate: false });
  const code = error instanceof ApiError ? error.code : null;
  const set = (patch: Partial<typeof v>) => setV((cur) => ({ ...cur, ...patch }));
  const setLine = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function submit() {
    const found: string[] = [];
    const amount = (text: string, what: string, required: boolean) => {
      if (!text.trim() || /^0+(\.0+)?$/.test(text.trim())) {
        if (required) found.push(`Enter ${what}`);
        return 0;
      }
      const paise = parseRupees(text);
      if (paise === null) found.push(`${what} is not an amount`);
      return paise ?? 0;
    };
    const payload: ExpensePayload = {
      vendor: v.vendor.trim(),
      spentOn: v.spentOn.trim(),
      category: v.category,
      paymentMethod: v.paymentMethod,
      currency: v.currency,
      totalPaise: amount(v.total, "the total", true),
      taxPaise: amount(v.tax, "the tax", false),
      notes: v.notes.trim() || null,
      invoiceNumber: v.invoiceNumber.trim() || null,
      gstin: v.gstin.trim().toUpperCase() || null,
      lines: lines.map((l, i) => ({
        ...(l.id ? { id: l.id } : {}),
        name: l.name.trim(),
        quantity: l.quantity.trim() || null,
        unitPricePaise: l.unitPrice.trim() ? amount(l.unitPrice, `item ${i + 1} price`, false) : null,
        amountPaise: amount(l.amount, `item ${i + 1} amount`, false),
      })),
      acknowledgeTotalMismatch: ack.mismatch,
      allowDuplicate: ack.duplicate,
    };
    const parsed = createExpenseSchema.safeParse(payload);
    if (!parsed.success) for (const issue of parsed.error.issues) if (issue.path[0] !== "totalPaise") found.push(issue.path[0] === "lines" ? `Item ${Number(issue.path[1]) + 1}: ${issue.message}` : issue.message);
    setProblems([...new Set(found)]);
    if (!found.length) onSubmit(payload);
  }

  return (
    <Sheet title={initial ? "Correct expense" : "Add expense"} onClose={saving ? () => {} : onClose}>
      <Field label="Vendor" value={v.vendor} onChangeText={(vendor) => set({ vendor })} />
      <Field label="Date" hint="YYYY-MM-DD" value={v.spentOn} onChangeText={(spentOn) => set({ spentOn })} />
      <Field label="Total" keyboardType="decimal-pad" value={v.total} onChangeText={(total) => set({ total })} />
      <Field label="Tax (optional)" keyboardType="decimal-pad" value={v.tax} onChangeText={(tax) => set({ tax })} />
      <SectionTitle>Category</SectionTitle>
      <ChipRow>
        {EXPENSE_CATEGORIES.map((c) => (
          <Chip key={c} label={EXPENSE_CATEGORY_LABELS[c]} on={v.category === c} onPress={() => set({ category: c })} />
        ))}
      </ChipRow>
      <SectionTitle>Paid by</SectionTitle>
      <ChipRow>
        {EXPENSE_PAYMENT_METHODS.map((m) => (
          <Chip key={m} label={EXPENSE_PAYMENT_LABELS[m]} on={v.paymentMethod === m} onPress={() => set({ paymentMethod: m })} />
        ))}
      </ChipRow>
      <SectionTitle>Currency</SectionTitle>
      <ChipRow>
        {EXPENSE_CURRENCIES.map((c) => (
          <Chip key={c} label={c} on={v.currency === c} onPress={() => set({ currency: c })} />
        ))}
      </ChipRow>
      <Field label="Invoice number (optional)" maxLength={40} value={v.invoiceNumber} onChangeText={(invoiceNumber) => set({ invoiceNumber })} />
      <Field label="GSTIN (optional)" maxLength={15} autoCapitalize="characters" value={v.gstin} onChangeText={(gstin) => set({ gstin })} />
      <Field label="Notes (optional)" maxLength={500} value={v.notes} onChangeText={(notes) => set({ notes })} />
      <SectionTitle>Items (optional)</SectionTitle>
      {lines.map((l, i) => (
        <Card key={l.key} label={`Item ${i + 1}`}>
          <View style={{ gap: space.sm }}>
            <Field label={`Item ${i + 1} name`} editable={!l.stocked} value={l.name} onChangeText={(name) => setLine(l.key, { name })} />
            <Field label={`Item ${i + 1} quantity`} editable={!l.stocked} keyboardType="decimal-pad" value={l.quantity} onChangeText={(quantity) => setLine(l.key, { quantity })} />
            <Field label={`Item ${i + 1} unit price`} keyboardType="decimal-pad" value={l.unitPrice} onChangeText={(unitPrice) => setLine(l.key, { unitPrice })} />
            <Field label={`Item ${i + 1} amount`} editable={!l.stocked} keyboardType="decimal-pad" value={l.amount} onChangeText={(amount) => setLine(l.key, { amount })} />
          </View>
          {l.stocked ? <Body tone="muted">In inventory</Body> : <Button label={`Remove item ${i + 1}`} variant="secondary" onPress={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />}
        </Card>
      ))}
      <Button label="Add item" variant="secondary" onPress={() => setLines((ls) => [...ls, { key: ++nextKey, name: "", quantity: "", unitPrice: "", amount: "", stocked: false }])} />

      {problems.map((p) => (
        <Body key={p} tone="error">{p}</Body>
      ))}
      {error ? <Body tone="error">{describeError(error).message}</Body> : null}
      {code === "TOTAL_MISMATCH" || ack.mismatch ? (
        <ChipRow>
          <Chip label="The total is right, even though the items do not add up" on={ack.mismatch} onPress={() => setAck((a) => ({ ...a, mismatch: !a.mismatch }))} />
        </ChipRow>
      ) : null}
      {code === "POSSIBLE_DUPLICATE" || ack.duplicate ? (
        <ChipRow>
          <Chip label="This is a different expense, not a duplicate" on={ack.duplicate} onPress={() => setAck((a) => ({ ...a, duplicate: !a.duplicate }))} />
        </ChipRow>
      ) : null}
      <Button label={submitLabel} onPress={submit} busy={saving} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={saving} />
    </Sheet>
  );
}
