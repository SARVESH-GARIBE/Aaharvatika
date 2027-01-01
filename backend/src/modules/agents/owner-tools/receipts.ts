import { createExpenseSchema, EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, EXPENSE_LIMITS, EXPENSE_PAYMENT_LABELS, EXPENSE_PAYMENT_METHODS, PERMISSIONS, receiptUploadSchema, type ReceiptField } from "@aaharvatika/shared";
import { z } from "zod";
import { rupees } from "../../whatsapp/info-text.js";
import type { AgentTool } from "../tool-gate.js";
import type { OwnerToolOptions } from "./context.js";
import { saveDraft, type DraftValues } from "./drafts.js";
import { amount, Ask, askAmount, clean, dateLabel, dayText, name, none, toPaise, type Kit } from "./kit.js";

/**
 * A photographed bill. The expense page's own reader reads it; nothing it read becomes an expense until the messwala
 * confirms. A value the reader was not sure of is not filled in: it is asked for.
 */
export function createReceiptTools(kit: Kit, options: OwnerToolOptions): AgentTool[] {
  const { prisma, read, write, now, onDay } = kit;

  const save = write({
    name: "save_bill",
    description: "Details of the bill photo they just sent. amount is in rupees. day is the date on the bill.",
    permission: PERMISSIONS.EXPENSES_MANAGE,
    kind: "EXPENSE_ADD",
    hidden: true,
    input: z.strictObject({ shop: name.optional(), amount: amount.optional(), day: dayText.optional(), category: z.enum(EXPENSE_CATEGORIES).optional(), paid_by: z.enum(EXPENSE_PAYMENT_METHODS).optional() }),
    steps: [
      { key: "amount", ask: "I could not read the total for certain. How much was the bill, in rupees?", kind: "amount" },
      { key: "shop", ask: "Which shop is the bill from?" },
      { key: "day", ask: "What is the date on the bill? For example today or 15 Jan.", choices: [{ label: "Today", value: "today" }, { label: "Yesterday", value: "yesterday" }] },
      { key: "category", ask: "What was it for?", choices: EXPENSE_CATEGORIES.map((c) => ({ label: EXPENSE_CATEGORY_LABELS[c], value: c })) },
    ],
    prepare: async (access, i, values) => {
      const receiptId = values["receiptId"];
      if (typeof receiptId !== "string") throw new Ask("Send the photo of the bill again.");
      const spentOn = await onDay(access, i.day, "past");
      const totalPaise = toPaise(i.amount);
      // Items and tax belong to the total that was read: with another total they no longer fit, and are left out.
      const same = values["readTotalPaise"] === totalPaise;
      const lines = same && Array.isArray(values["lines"]) ? values["lines"] : [];
      const taxPaise = same && typeof values["taxPaise"] === "number" ? values["taxPaise"] : 0;
      const invoiceNumber = typeof values["invoiceNumber"] === "string" ? values["invoiceNumber"] : null;
      const paymentMethod = i.paid_by ?? "OTHER";
      createExpenseSchema.parse({ vendor: i.shop, spentOn, category: i.category, paymentMethod, totalPaise, taxPaise, notes: null, receiptId, invoiceNumber, lines, acknowledgeTotalMismatch: true });
      const again = await prisma.expense.count({ where: { messId: access.messId, voidedAt: null, spentOn: new Date(`${spentOn}T00:00:00Z`), totalPaise: BigInt(totalPaise), vendor: { equals: i.shop, mode: "insensitive" } } });
      return {
        params: { vendor: i.shop, spentOn, category: i.category, paymentMethod, totalPaise: String(totalPaise), receiptId, taxPaise: String(taxPaise), lines: JSON.stringify(lines), ...(invoiceNumber ? { invoiceNumber } : {}) },
        summary: [
          `Record this bill: ${rupees(totalPaise)} at ${clean(i.shop)} on ${dateLabel(spentOn)} as ${EXPENSE_CATEGORY_LABELS[i.category]}, paid: ${EXPENSE_PAYMENT_LABELS[paymentMethod]}.`,
          ...(lines.length ? [`${lines.length} item${lines.length === 1 ? "" : "s"} and the photo are kept with it.`] : ["The photo is kept with it."]),
          ...(again ? ["NOTE: the same expense is already recorded for that day; this adds another."] : []),
        ].join(" "),
      };
    },
  });

  const scan: AgentTool = { ...read("read_bill_photo", PERMISSIONS.EXPENSES_MANAGE, "Reads the bill photo in this message.", none, async (access, _i, caller) => {
    if (!caller.media) throw new Ask("Send a photo of the bill.");
    if (!options.scanReceipt) throw new Ask("Reading bill photos is not available here. Send the amount and what it was for, or add the bill on the dashboard (Expenses).");
    const file = await caller.media();
    const upload = receiptUploadSchema.safeParse({ mimeType: file.mimeType.split(";")[0]!.trim(), data: file.data.toString("base64") });
    if (!upload.success || file.data.length > EXPENSE_LIMITS.maxImageBytes) throw new Ask(`I can read a photo (JPEG, PNG or WebP) up to ${Math.floor(EXPENSE_LIMITS.maxImageBytes / 1_048_576)} MB. Send the bill as a photo, or add it on the dashboard (Expenses).`);
    const r = await options.scanReceipt(access.tenant, upload.data, { userId: caller.userId, ipAddress: undefined });
    if (r.duplicateExpenseId) throw new Ask("This same photo is already saved as an expense. Nothing was added.");
    const d = r.draft;
    if (r.status === "FAILED" || (d.totalPaise === null && d.vendor === null && d.lines.length === 0)) {
      throw new Ask(`${r.warnings[0] ?? "I could not read this bill clearly."}\nSend a sharper photo, or just tell me the amount and what it was for.`);
    }
    if (d.currency !== null && d.currency !== "INR") throw new Ask(`This bill is in ${d.currency}. Add it on the dashboard (Expenses), where the amount in rupees can be entered.`);

    const sure = (field: ReceiptField) => r.fields[field] === undefined;
    const total = sure("totalPaise") ? d.totalPaise : null;
    const values: DraftValues = {
      receiptId: r.receiptId,
      ...(total !== null ? { amount: total / 100, readTotalPaise: total } : {}),
      ...(sure("vendor") && d.vendor && d.vendor.trim().length >= 2 ? { shop: d.vendor.trim().slice(0, 60) } : {}),
      ...(sure("spentOn") && d.spentOn ? { day: d.spentOn } : {}),
      ...(d.category ? { category: d.category } : {}),
      ...(sure("paymentMethod") && d.paymentMethod ? { paid_by: d.paymentMethod } : {}),
      ...(sure("taxPaise") && d.taxPaise !== null ? { taxPaise: d.taxPaise } : {}),
      ...(sure("invoiceNumber") && d.invoiceNumber ? { invoiceNumber: d.invoiceNumber } : {}),
      ...(sure("lines") && total !== null ? { lines: d.lines } : {}),
    };
    await saveDraft(prisma, caller.linkId, access.messId, { tool: "save_bill", pending: "", values }, await now());
    const next = save.role === "MESSWALA" ? await save.run(access, {}, caller) : "";
    const reply = typeof next === "string" ? { text: next } : next;
    const known = [
      ...(typeof values["shop"] === "string" ? [`Shop: ${clean(values["shop"])}`] : []),
      ...(typeof values["day"] === "string" ? [`Date: ${dateLabel(values["day"])}`] : []),
      ...(total !== null ? [`Total: ${rupees(total)}`] : []),
      ...(Array.isArray(values["lines"]) ? d.lines.slice(0, 10).map((l) => `• ${clean(l.name)}: ${rupees(l.amountPaise)}`) : []),
    ];
    return { ...reply, text: [`I read this from the photo. Please check it against the bill.`, ...known, "", reply.text].join("\n") };
  }), hidden: true };

  return [save, scan];
}
