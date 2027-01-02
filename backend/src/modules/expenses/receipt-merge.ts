/**
 * Puts the two readings together (the model's, when there is one, and the local OCR's) and says which values the
 * person should look at. The model reads a photo far better than the local engine, so its values fill the form; any
 * that the local reading does not bear out are listed in `check`, for the person to compare before saving.
 */
import { type ReceiptDraft, type ReceiptField } from "@aaharvatika/shared";
import { reconciles } from "./receipt-checks.js";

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

export function mergeDrafts(local: ReceiptDraft, model: ReceiptDraft | null, confidence: number): ReceiptDraft {
  // A page the engine was mostly unsure of is not used, and not checked against.
  const usable = confidence >= USELESS;
  const first = model ?? local;
  // With no model reading the local one stands alone; with one, it is the cross-check (unless it was too poor to use).
  const other = model ? (usable ? local : null) : local;
  const refused = new Set<ReceiptField>(local.unread);

  /** The model's value; where it read none, the local one if that reading is worth anything. */
  const settle = <T>(l: T | null, m: T | null): T | null => (model ? (m ?? (usable ? l : null)) : l);

  const draft: ReceiptDraft = {
    vendor: settle(local.vendor, model?.vendor ?? null),
    spentOn: settle(local.spentOn, model?.spentOn ?? null),
    currency: first.currency ?? other?.currency ?? null,
    totalPaise: first.totalPaise ?? other?.totalPaise ?? null,
    taxPaise: first.taxPaise ?? other?.taxPaise ?? null,
    lines: first.lines.length ? first.lines : (other?.lines ?? []),
    invoiceNumber: settle(local.invoiceNumber, model?.invoiceNumber ?? null),
    gstin: settle(local.gstin, model?.gstin ?? null),
    paymentMethod: first.paymentMethod ?? other?.paymentMethod ?? null,
    category: first.category ?? other?.category ?? null,
    check: [],
    unread: [],
  };
  // The model's figures do not add up but the local ones do: take the ones that do.
  if (model && other && !reconciles(draft) && reconciles(other)) {
    draft.lines = other.lines;
    draft.totalPaise = other.totalPaise;
    draft.taxPaise = other.taxPaise;
  }

  const both = model !== null && other !== null;
  const alone = model === null && confidence >= SURE;
  const agree = <T>(a: T | null, b: T | null | undefined) => a !== null && a === b;
  const flag = (field: ReceiptField, present: boolean, trusted: boolean) => {
    if (present && !trusted) draft.check.push(field);
  };
  const adds = reconciles(draft);
  flag("vendor", draft.vendor !== null, both && !!model!.vendor && !!other.vendor && sameName(model!.vendor, other.vendor));
  flag("spentOn", draft.spentOn !== null, alone || (both && agree(model!.spentOn, other.spentOn)));
  // A currency read from the printed symbols stands on its own; one only the model saw is shown for checking.
  flag("currency", draft.currency !== null, other?.currency === draft.currency);
  flag("totalPaise", draft.totalPaise !== null, adds || alone || (both && agree(model!.totalPaise, other.totalPaise)));
  flag("taxPaise", draft.taxPaise !== null, alone || (both && agree(model!.taxPaise, other.taxPaise)) || (adds && draft.taxPaise! > 0 && Math.abs(draft.lines.reduce((a, l) => a + l.amountPaise, 0) + draft.taxPaise! - draft.totalPaise!) <= 100));
  flag("lines", draft.lines.length > 0, adds);
  flag("invoiceNumber", draft.invoiceNumber !== null, alone || (both && agree(model!.invoiceNumber, other.invoiceNumber)));
  flag("gstin", draft.gstin !== null, alone || (both && agree(model!.gstin, other.gstin)));

  // Refused by the local checks and not read by the model either: blank, and said so.
  draft.unread = FIELDS.filter(([f, has]) => refused.has(f) && !has(draft)).map(([f]) => f);
  return draft;
}
