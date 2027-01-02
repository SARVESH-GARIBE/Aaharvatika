import { EXPENSE_CATEGORY_LABELS, EXPENSE_PAYMENT_LABELS, STOCK_UNIT_LABELS, type ExpenseDetailView, type ExpenseLineView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ApiError } from "../api/client";
import { listItems } from "../inventory/inventory.api";
import { describeError } from "../lib/errors";
import { formatDay, formatPaise } from "../lib/format";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Chip, ErrorState, Field, Pill, Sheet, Splash } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { expenseKey, getExpense, stockLine, updateExpense, voidExpense } from "./expenses.api";
import { ExpenseSheet, type ExpensePayload } from "./ExpenseSheet";

const GROCERY = ["GROCERY", "VEGETABLES", "DAIRY"];

/** One expense: its items (each grocery item can go to inventory once), corrections and history. */
export default function ExpenseDetailScreen() {
  const { expenseId, messId: fromLink } = useLocalSearchParams<{ expenseId: string; messId?: string }>();
  const { active } = useActiveMess();
  const messId = fromLink ?? active.messId;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [stocking, setStocking] = useState<ExpenseLineView | null>(null);
  const key = [...expenseKey(messId), "one", expenseId];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => getExpense(messId, expenseId, signal) });
  const saved = (next: ExpenseDetailView) => {
    qc.setQueryData(key, next);
    void qc.invalidateQueries({ queryKey: expenseKey(messId) });
    setEditing(false);
    setVoiding(false);
    setStocking(null);
  };
  const update = useMutation({ mutationFn: (p: ExpensePayload) => updateExpense(messId, expenseId, { ...p, expectedVersion: query.data!.version }), onSuccess: saved });
  const cancel = useMutation({ mutationFn: () => voidExpense(messId, expenseId, reason.trim()), onSuccess: saved });

  if (query.isPending) return <Splash />;
  if (!query.data) {
    const err = describeError(query.error);
    return <ErrorState title="Could not load the expense" message={err.message} requestId={err.requestId} onRetry={() => void query.refetch()} />;
  }
  const e = query.data;
  const amount = (paise: number) => (e.currency === "INR" ? formatPaise(paise) : `${e.currency} ${(paise / 100).toFixed(2)}`);

  return (
    <Page>
      <Card title={e.vendor}>
        <Body>{amount(e.totalPaise)}</Body>
        <Body tone="muted">{`${formatDay(e.spentOn)} · ${EXPENSE_CATEGORY_LABELS[e.category]} · ${EXPENSE_PAYMENT_LABELS[e.paymentMethod]}`}</Body>
        {e.taxPaise ? <Body tone="muted">{`Tax ${amount(e.taxPaise)}`}</Body> : null}
        {e.invoiceNumber ? <Body tone="muted">{`Invoice ${e.invoiceNumber}`}</Body> : null}
        {e.gstin ? <Body tone="muted">{`GSTIN ${e.gstin}`}</Body> : null}
        {e.notes ? <Body>{e.notes}</Body> : null}
        {e.receiptId ? <Body tone="muted">A receipt photo is attached. See it on the website.</Body> : null}
        {e.voided ? <Pill text={`Voided: ${e.voidReason ?? ""}`} tone="danger" /> : null}
      </Card>
      {e.voided ? null : (
        <>
          <Button label="Correct" variant="secondary" onPress={() => (update.reset(), setEditing(true))} />
          <Button label="Void" variant="danger" onPress={() => (cancel.reset(), setVoiding(true))} />
        </>
      )}
      {e.lines.map((l) => (
        <Card key={l.id} title={l.name}>
          <Body tone="muted">{`${l.quantity ? `${l.quantity} · ` : ""}${amount(l.amountPaise)}`}</Body>
          {l.stock ? <Body>{`In inventory: ${l.stock.quantity} ${STOCK_UNIT_LABELS[l.stock.unit as keyof typeof STOCK_UNIT_LABELS]} of ${l.stock.itemName}`}</Body> : null}
          {!e.voided && !l.stock && GROCERY.includes(e.category) ? <Button label={`Add ${l.name} to stock`} variant="secondary" onPress={() => setStocking(l)} /> : null}
        </Card>
      ))}
      <Card title="Change history">
        {e.history.map((h) => (
          <Body key={`${h.version}-${h.action}`} tone="muted">{`${formatDay(h.at)} · ${h.by} · ${h.changes.join("; ") || h.action.toLowerCase()}`}</Body>
        ))}
      </Card>

      {editing ? <ExpenseSheet initial={e} saving={update.isPending} error={update.error} submitLabel="Save correction" onSubmit={(p) => update.mutate(p)} onClose={() => setEditing(false)} /> : null}
      {voiding ? (
        <Sheet title="Void this expense?" onClose={cancel.isPending ? () => {} : () => setVoiding(false)}>
          <Field label="Why is it void?" maxLength={200} value={reason} onChangeText={setReason} />
          {cancel.isError ? <Body tone="error">{describeError(cancel.error).message}</Body> : null}
          <Button label="Void expense" variant="danger" busy={cancel.isPending} disabled={reason.trim().length < 3} onPress={() => cancel.mutate()} />
          <Button label="Cancel" variant="secondary" onPress={() => setVoiding(false)} disabled={cancel.isPending} />
        </Sheet>
      ) : null}
      {stocking ? <StockSheet messId={messId} expenseId={expenseId} line={stocking} onSaved={saved} onClose={() => setStocking(null)} /> : null}
    </Page>
  );
}

function StockSheet({ messId, expenseId, line, onSaved, onClose }: { messId: string; expenseId: string; line: ExpenseLineView; onSaved: (e: ExpenseDetailView) => void; onClose: () => void }) {
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState(line.quantity ?? "");
  const [expiresOn, setExpiresOn] = useState("");
  const [confirmRepeat, setConfirmRepeat] = useState(false);
  const inventory = useQuery({ queryKey: ["mess", messId, "inventory", "items", "expense"], queryFn: ({ signal }) => listItems(messId, signal) });
  const stock = useMutation({ mutationFn: () => stockLine(messId, expenseId, line.id, { itemId, quantity: quantity.trim(), ...(expiresOn.trim() ? { expiresOn: expiresOn.trim() } : {}), ...(confirmRepeat ? { confirmRepeat } : {}) }), onSuccess: onSaved });
  const unit = inventory.data?.items.find((i) => i.id === itemId)?.unit;
  const repeat = confirmRepeat || (stock.error instanceof ApiError && stock.error.code === "STOCKED_BEFORE_VOID");
  return (
    <Sheet title={`Add ${line.name} to inventory`} onClose={stock.isPending ? () => {} : onClose}>
      <ChipRow>
        {inventory.data?.items.map((i) => (
          <Chip key={i.id} label={i.name} on={itemId === i.id} onPress={() => setItemId(i.id)} />
        ))}
      </ChipRow>
      {inventory.data && inventory.data.items.length === 0 ? <Body>No ingredients yet. Add one under Inventory first.</Body> : null}
      {inventory.isError ? <Body tone="error">{describeError(inventory.error).message}</Body> : null}
      <Field label={unit ? `Quantity in ${STOCK_UNIT_LABELS[unit]}` : "Quantity"} keyboardType="decimal-pad" value={quantity} onChangeText={setQuantity} />
      <Field label="Expiry date (optional)" hint="YYYY-MM-DD" value={expiresOn} onChangeText={setExpiresOn} />
      {repeat ? (
        <ChipRow>
          <Chip label="This is new stock: add it again" on={confirmRepeat} onPress={() => setConfirmRepeat(!confirmRepeat)} />
        </ChipRow>
      ) : null}
      <Body tone="muted">If you already entered this purchase in Inventory, do not add it again.</Body>
      {stock.isError ? <Body tone="error">{describeError(stock.error).message}</Body> : null}
      <Button label="Add purchase to inventory" busy={stock.isPending} disabled={!itemId || !/^\d+(\.\d{1,3})?$/.test(quantity.trim())} onPress={() => stock.mutate()} />
      <Button label="Cancel" variant="secondary" onPress={onClose} disabled={stock.isPending} />
    </Sheet>
  );
}
