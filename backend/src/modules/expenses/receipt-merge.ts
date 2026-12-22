/**
 * Puts the two readings together (the model's, when there is one, and the local OCR's) and says which values the
 * person should look at. The model is never taken at its word: a figure it gives must be found among the numbers
 * the local reading is sure of, and when there is nothing local to check against, only what the bill's own arithmetic
 * bears out is kept. A value that cannot be backed is left BLANK and listed in `unread`, not shown with a warning.
 */
import { type ReceiptDraft, type ReceiptField } from "@aaharvatika/shared";
import { reconciles } from "./receipt-checks.js";
import { amountsIn } from "./receipt-parser.js";

export { reconciles };

/** Above this the local OCR is trusted on its own for numbers and dates. */
const SURE = 80;
/** Below this the local reading as a whole is not used at all, and not even checked against. */
const USELESS = 50;

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const sameName = (a: string, b: string) => {
  const [x, y] = [plain(a), plain(b)];
  return x === y || (Math.min(x.length, y.length) >= 5 && (x.includes(y) || y.includes(x)));
};

const FIELDS: [ReceiptField, (d: ReceiptDraft) => boolean][] = [
  ["vendor", (d) => d.vendor !== null],
  ["spentOn", (d) => d.spentOn !== null],
  ["totalPaise", (d) => d.totalPaise !== null],
  ["taxPaise", (d) => d.taxPaise !== null],
  ["lines", (d) => d.lines.length > 0],
  ["invoiceNumber", (d) => d.invoiceNumber !== null],
  ["gstin", (d) => d.gstin !== null],
];

/**
 * What of the model's figures can be backed. With local text to check against (at least two printed amounts), they
 * must be among them. Without it, only the figures that add up are kept, and nothing about who, when or which invoice.
 * (The vendor, date, invoice number and GSTIN are settled in mergeDrafts, where both readings are at hand.)
 */
function grounded(model: ReceiptDraft, localText: string): ReceiptDraft | null {
  const amounts = amountsIn(localText);
  let draft: ReceiptDraft;
  if (amounts.size >= 2) {
    const lines = model.lines.filter((l) => amounts.has(l.amountPaise));
    const totalPaise = model.totalPaise !== null && amounts.has(model.totalPaise) ? model.totalPaise : null;
    draft = {
      ...model,
      lines,
      totalPaise,
      taxPaise: model.taxPaise !== null && (amounts.has(model.taxPaise) || reconciles({ ...model, lines, totalPaise })) ? model.taxPaise : null,
    };
  } else {
    const adds = reconciles(model);
    draft = {
      ...model,
      vendor: null,
      spentOn: null,
      invoiceNumber: null,
      category: null,
      totalPaise: adds ? model.totalPaise : null,
      taxPaise: adds ? model.taxPaise : null,
      lines: adds ? model.lines : [],
    };
  }
  const anything = draft.totalPaise !== null || draft.lines.length > 0 || draft.gstin !== null || draft.currency !== null || draft.paymentMethod !== null;
  return anything ? draft : null;
}

export function mergeDrafts(local: ReceiptDraft, model: ReceiptDraft | null, confidence: number, localText: string): ReceiptDraft {
  // A page the engine was mostly unsure of is not used, and not checked against.
  const usable = confidence >= USELESS;
  const backed = model ? grounded(model, usable ? localText : "") : null;
  const first = backed ?? local;
  // With no model reading the local one stands alone; with one, it is the cross-check (unless it was too poor to use).
  const other = backed ? (usable ? local : null) : local;
  const refused = new Set<ReceiptField>(local.unread);

  // Who, when and which invoice cannot be checked by arithmetic. With a model in play, a value stands only if the
  // local reading has it and the model does not contradict it; the model alone, or the two disagreeing, leaves it blank.
  const settle = <T>(field: ReceiptField, l: T | null, m: T | null, same: (a: T, b: T) => boolean = (a, b) => a === b): T | null => {
    if (!backed) return l;
    if (l === null || !usable) {
      if (m !== null) refused.add(field);
      return l !== null && usable ? l : null;
    }
    if (m === null) return l;
    if (same(l, m)) return m;
    refused.add(field);
    return null;
  };

  const draft: ReceiptDraft = {
    vendor: settle("vendor", local.vendor, backed?.vendor ?? null, sameName),
    spentOn: settle("spentOn", local.spentOn, backed?.spentOn ?? null),
    currency: first.currency ?? other?.currency ?? null,
    totalPaise: first.totalPaise ?? other?.totalPaise ?? null,
    taxPaise: first.taxPaise ?? other?.taxPaise ?? null,
    lines: first.lines.length ? first.lines : (other?.lines ?? []),
    invoiceNumber: settle("invoiceNumber", local.invoiceNumber, backed?.invoiceNumber ?? null),
    gstin: settle("gstin", local.gstin, backed?.gstin ?? null),
    paymentMethod: first.paymentMethod ?? other?.paymentMethod ?? null,
    category: first.category ?? other?.category ?? null,
    check: [],
    unread: [],
  };
  // The model's figures do not add up but the local ones do: take the ones that do.
  if (backed && other && !reconciles(draft) && reconciles(other)) {
    draft.lines = other.lines;
    draft.totalPaise = other.totalPaise;
    draft.taxPaise = other.taxPaise;
  }

  const both = backed !== null && other !== null;
  const alone = backed === null && confidence >= SURE;
  const agree = <T>(a: T | null, b: T | null | undefined) => a !== null && a === b;
  const flag = (field: ReceiptField, present: boolean, trusted: boolean) => {
    if (present && !trusted) draft.check.push(field);
  };
  const adds = reconciles(draft);
  flag("vendor", draft.vendor !== null, both && !!backed.vendor && !!other.vendor && sameName(backed.vendor, other.vendor));
  flag("spentOn", draft.spentOn !== null, alone || (both && agree(backed.spentOn, other.spentOn)));
  // A currency read from the printed symbols stands on its own; one only the model saw is shown for checking.
  flag("currency", draft.currency !== null, other?.currency === draft.currency);
  flag("totalPaise", draft.totalPaise !== null, adds || alone || (both && agree(backed.totalPaise, other.totalPaise)));
  flag("taxPaise", draft.taxPaise !== null, alone || (both && agree(backed.taxPaise, other.taxPaise)) || (adds && draft.taxPaise! > 0 && Math.abs(draft.lines.reduce((a, l) => a + l.amountPaise, 0) + draft.taxPaise! - draft.totalPaise!) <= 100));
  flag("lines", draft.lines.length > 0, adds);
  flag("invoiceNumber", draft.invoiceNumber !== null, alone || (both && agree(backed.invoiceNumber, other.invoiceNumber)));
  flag("gstin", draft.gstin !== null, alone || (both && agree(backed.gstin, other.gstin)));

  // Seen but not backed (the model gave it, the checks refused it) or refused by the local checks: blank, and said so.
  const lost = (d: ReceiptDraft | null) => (d ? FIELDS.filter(([, has]) => has(d)).map(([f]) => f) : []);
  if (model) for (const f of lost(model)) if (!lost(backed).includes(f)) refused.add(f);
  draft.unread = FIELDS.filter(([f, has]) => refused.has(f) && !has(draft)).map(([f]) => f);
  return draft;
}
