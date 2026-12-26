import { createHash } from "node:crypto";
import {
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_LIMITS,
  EXPENSE_PAYMENT_LABELS,
  formatQuantity,
  INVENTORY_LIMITS,
  parseQuantity,
  type CreateExpenseRequest,
  type ExpenseCurrency,
  type ExpenseDetailView,
  type ExpenseListResponse,
  type ExpensesQuery,
  type ExpenseSummaryResponse,
  type ExpenseView,
  type ForeignTotal,
  type ReceiptDraft,
  type ReceiptField,
  type ReceiptFieldFlags,
  type ReceiptScanResponse,
  type ReceiptUploadRequest,
  type StockExpenseLineRequest,
  type UpdateExpenseRequest,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import type { AssistantModel } from "../assistant/gemini.client.js";
import { recordAudit } from "../audit/audit.service.js";
import { readMessToday } from "../billing/billing-tx.js";
import { recordStockInTx } from "../inventory/inventory.service.js";
import type { Actor } from "../mess/mess.service.js";
import { addDays } from "../menus/domain/calendar.js";
import type { Logger } from "pino";
import type { OcrEngine, OcrReading } from "./receipt-ocr.js";
import { reliableRead } from "./receipt-checks.js";
import { acceptPhoto, assessPhoto, forModel, forOcr, rectifyReceipt, turned } from "./receipt-image.js";
import { mergeDrafts, reconciles } from "./receipt-merge.js";
import { emptyDraft, fillGaps, parseReceipt, structureWithModel } from "./receipt-parser.js";
import { readWithModel } from "./receipt-vision.js";
import type { ExportBill } from "./export.js";

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const todayOf = (clock?: () => Date) => istDay(clock?.() ?? new Date());
const yearAgo = (clock?: () => Date) => istDay(new Date((clock?.() ?? new Date()).getTime() - 366 * 86_400_000));

/**
 * The mess's expenses (messwala only). Nothing read from a receipt is saved until a person submits the reviewed form.
 * Expenses are never deleted: they are corrected (with an append-only history) or voided. Adding a purchase line to
 * inventory happens in the same transaction that marks the line, so it cannot be added twice. The students' billing
 * ledger is not touched anywhere here.
 */

/** An export is meant for a month or a year, not for ever. */
const EXPORT_MAX_BILLS = 5000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = () => AppError.notFound("Expense not found");
const GROCERY_CATEGORIES = new Set(["GROCERY", "VEGETABLES", "DAIRY"]);
const day = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
const money = (currency: string, paise: number | bigint) => `${currency === "INR" ? "₹" : `${currency} `}${(Number(paise) / 100).toFixed(2)}`;

const SELECT = { id: true, vendor: true, spentOn: true, category: true, paymentMethod: true, currency: true, totalPaise: true, taxPaise: true, notes: true, invoiceNumber: true, gstin: true, receiptId: true, voidedAt: true, voidReason: true, version: true, createdAt: true } as const;
type Row = Prisma.ExpenseGetPayload<{ select: typeof SELECT }>;
const view = (e: Row): ExpenseView => ({
  id: e.id, vendor: e.vendor, spentOn: day(e.spentOn), category: e.category, paymentMethod: e.paymentMethod, currency: e.currency as ExpenseCurrency, totalPaise: Number(e.totalPaise), taxPaise: Number(e.taxPaise),
  notes: e.notes, invoiceNumber: e.invoiceNumber, gstin: e.gstin, hasReceipt: e.receiptId !== null, voided: e.voidedAt !== null, version: e.version, createdAt: e.createdAt.toISOString(),
});

/** Below this the local reading is poor: it may be a sideways photo. */
const POOR_OCR = 55;
const FIELD_WORDS: Record<ReceiptField, string> = { vendor: "vendor", spentOn: "date", currency: "currency", totalPaise: "total", taxPaise: "tax", lines: "items", invoiceNumber: "invoice number", gstin: "GSTIN", paymentMethod: "payment method" };

/** Shown when the photo cannot be read reliably. Nothing is filled in. */
export const UNREADABLE_MESSAGE = "Unable to read this bill clearly. Please upload a sharper, well-lit image. No information has been added.";
/** A total-only bill (no item lines) needs at least this OCR confidence to be kept. */
const SURE_TOTAL_ONLY = 80;
const ENGINE_SLOW_MESSAGE = "Reading the photo took too long. Please try again with a sharper, well-lit image, or enter the details yourself. No information has been added.";
const ENGINE_FAILED_MESSAGE = "This bill could not be read just now. Please try again with a sharper, well-lit image, or enter the details yourself. No information has been added.";

/** A line the OCR was not sure of is never used as a value; what it was about is said, so the person types it. */
const UNREAD_HINTS: [ReceiptField, RegExp][] = [
  ["totalPaise", /total|net payable|amount payable|net amount/i],
  ["taxPaise", /\b[csi]?gst\b|\bvat\b|\btax\b/i],
  ["spentOn", /\bdate\b|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/],
  ["gstin", /gstin/i],
  ["invoiceNumber", /invoice|bill\s*no|receipt\s*no/i],
  ["lines", /\d[.,]\d{2}\s*$/],
];
const isBlank = (d: ReceiptDraft, field: ReceiptField) => {
  if (field === "lines") return d.lines.length === 0;
  const value = d[field];
  return value === null || value === undefined;
};

/** The local OCR's reading of the photo; when it is poor and nothing else will read it, turned copies are tried too. */
async function readLocally(ocr: OcrEngine, photo: Buffer, tryTurned: () => Promise<boolean>): Promise<OcrReading> {
  const image = await forOcr(photo);
  let best = await ocr.recognize(image);
  if (best.confidence >= POOR_OCR || !(await tryTurned())) return best;
  for (const degrees of [90, 270, 180] as const) {
    const next = await ocr.recognize(await turned(image, degrees));
    // Only a clear improvement counts: a wrong way up also gives a low, noisy score.
    if (next.confidence > best.confidence + 10) best = next;
    if (best.confidence >= 70) break;
  }
  return best;
}

/** One more read of the straightened copy; a failing engine just means no second opinion. */
async function readFlat(ocr: OcrEngine, flat: Buffer): Promise<OcrReading | null> {
  try {
    return await ocr.recognize(await forOcr(flat));
  } catch {
    return null;
  }
}

type Input = Omit<CreateExpenseRequest, "receiptId">;

/** Totals in currencies other than the rupee, each on its own. */
const foreignTotals = (groups: { currency: string; _sum: { totalPaise: bigint | null }; _count: { _all: number } }[]): ForeignTotal[] =>
  groups
    .filter((g) => g.currency !== "INR")
    .map((g) => ({ currency: g.currency as ExpenseCurrency, totalPaise: Number(g._sum.totalPaise ?? 0), count: g._count._all }))
    .sort((a, b) => a.currency.localeCompare(b.currency));

/** Photos scanned but never saved with an expense: kept a day at most, and only the newest few per mess. */
export const MAX_UNSAVED_RECEIPTS = 10;
const UNSAVED_RECEIPT_MS = 86_400_000;
export async function purgeAbandonedReceipts(db: Prisma.TransactionClient | PrismaClient, now = new Date(), messId?: string): Promise<number> {
  const { count } = await db.expenseReceipt.deleteMany({ where: { ...(messId ? { messId } : {}), expense: null, createdAt: { lt: new Date(now.getTime() - UNSAVED_RECEIPT_MS) } } });
  return count;
}

export function createExpenseService(
  prisma: PrismaClient,
  deps: { ocr: OcrEngine; structurer?: AssistantModel | null; vision?: AssistantModel | null; clock?: () => Date; logger?: Logger },
) {
  const options = deps.clock ? { clock: deps.clock } : {};

  async function check(messId: string, input: Input, allowFuture = false): Promise<void> {
    const { businessDate } = await readMessToday(prisma, messId, options);
    if (!allowFuture && input.spentOn > businessDate) throw new AppError(400, "EXPENSE_DATE_IN_FUTURE", "An expense cannot be dated in the future");
    if (input.spentOn < addDays(businessDate, -EXPENSE_LIMITS.maxDaysBack)) throw new AppError(400, "EXPENSE_DATE_TOO_OLD", "That date is more than two years old");
    if (input.taxPaise > input.totalPaise) throw AppError.badRequest("Tax cannot be more than the total", { field: "taxPaise" });
    if (input.lines.length && !input.acknowledgeTotalMismatch) {
      const sum = input.lines.reduce((a, l) => a + l.amountPaise, 0);
      const close = (value: number) => Math.abs(value - input.totalPaise) <= EXPENSE_LIMITS.totalTolerancePaise;
      // Item prices may or may not already include the tax.
      if (!close(sum + input.taxPaise) && !close(sum)) throw new AppError(409, "TOTAL_MISMATCH", "The items and tax do not add up to the total", { itemsPaise: sum });
    }
  }

  /** The same vendor, day, currency and total, among expenses that count. */
  const duplicateOf = (tx: Prisma.TransactionClient, messId: string, input: Input, exceptId?: string) =>
    tx.expense.findFirst({
      where: { messId, voidedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}), spentOn: toDate(input.spentOn), currency: input.currency, totalPaise: BigInt(input.totalPaise), vendor: { equals: input.vendor, mode: "insensitive" } },
      select: { id: true },
    });

  const lineData = (messId: string, l: Input["lines"][number], position: number) => ({
    position, name: l.name, quantityMilli: l.quantity === null ? null : BigInt(parseQuantity(l.quantity)!), unitPricePaise: l.unitPricePaise === null ? null : BigInt(l.unitPricePaise), amountPaise: BigInt(l.amountPaise), messId,
  });

  async function revise(tx: Prisma.TransactionClient, messId: string, expenseId: string, version: number, action: string, changes: string[], actor: Actor) {
    const snapshot = await tx.expense.findUniqueOrThrow({ where: { messId_id: { messId, id: expenseId } }, select: { ...SELECT, lines: { orderBy: { position: "asc" }, select: { name: true, quantityMilli: true, unitPricePaise: true, amountPaise: true, stockMovementId: true } } } });
    const json = JSON.parse(JSON.stringify(snapshot, (_key, v: unknown) => (typeof v === "bigint" ? Number(v) : v))) as Prisma.InputJsonObject;
    await tx.expenseRevision.create({ data: { messId, expenseId, version, action, changes, snapshot: json, changedBy: actor.userId } });
  }

  const audit = (tx: Prisma.TransactionClient, action: "expense.created" | "expense.updated" | "expense.voided" | "expense.stock_added", tenant: TenantContext, actor: Actor, id: string, metadata: Prisma.InputJsonObject) =>
    recordAudit(tx, { action, actorUserId: actor.userId, messId: tenant.messId, targetType: "expense", targetId: id, metadata, ipAddress: actor.ipAddress });

  /** Locks the expense for a change; refuses other messes' ids and voided expenses. */
  async function lock(tx: Prisma.TransactionClient, messId: string, id: string): Promise<Row> {
    if (!UUID.test(id)) throw NOT_FOUND();
    await tx.$queryRaw`SELECT id FROM expenses WHERE mess_id = ${messId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    const row = await tx.expense.findUnique({ where: { messId_id: { messId, id } }, select: SELECT });
    if (!row) throw NOT_FOUND();
    if (row.voidedAt) throw AppError.conflict("EXPENSE_VOIDED", "This expense was voided and can no longer change");
    return row;
  }

  async function get(tenant: TenantContext, id: string): Promise<ExpenseDetailView> {
    if (!UUID.test(id)) throw NOT_FOUND();
    const e = await prisma.expense.findUnique({
      where: { messId_id: { messId: tenant.messId, id } },
      select: {
        ...SELECT,
        lines: { orderBy: { position: "asc" }, include: { stockMovement: { select: { itemId: true, quantityMilli: true, item: { select: { name: true, unit: true } } } } } },
        revisions: { orderBy: { createdAt: "asc" }, select: { version: true, action: true, changes: true, createdAt: true, changer: { select: { name: true } } } },
      },
    });
    if (!e) throw NOT_FOUND();
    return {
      ...view(e),
      receiptId: e.receiptId,
      voidReason: e.voidReason,
      lines: e.lines.map((l) => ({
        id: l.id, name: l.name, quantity: l.quantityMilli === null ? null : formatQuantity(Number(l.quantityMilli)), unitPricePaise: l.unitPricePaise === null ? null : Number(l.unitPricePaise), amountPaise: Number(l.amountPaise),
        stock: l.stockMovement ? { itemId: l.stockMovement.itemId, itemName: l.stockMovement.item.name, quantity: formatQuantity(Number(l.stockMovement.quantityMilli)), unit: l.stockMovement.item.unit } : null,
      })),
      history: e.revisions.map((r) => ({ version: r.version, action: r.action as "CREATED", at: r.createdAt.toISOString(), by: r.changer.name, changes: r.changes as string[] })),
    };
  }

  return {
    get,

    /** Stores the photo and returns what could be read from it. Saves NO expense. */
    async scan(tenant: TenantContext, input: ReceiptUploadRequest, actor: Actor): Promise<ReceiptScanResponse> {
      const uploaded = Buffer.from(input.data, "base64");
      if (uploaded.length > EXPENSE_LIMITS.maxImageBytes) throw new AppError(413, "IMAGE_TOO_LARGE", "The photo is too large");
      const photo = await acceptPhoto(uploaded, input.mimeType);
      const sha256 = createHash("sha256").update(photo.data).digest("hex");
      // Same lock as create, so a photo being attached is never removed underneath it.
      const receipt = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`expense:${tenant.messId}`}, 0))`;
        await purgeAbandonedReceipts(tx, new Date(), tenant.messId);
        // Reading the same photo again (a retry) reuses the stored copy.
        const same = await tx.expenseReceipt.findFirst({ where: { messId: tenant.messId, sha256, expense: null }, select: { id: true } });
        if (same) return same;
        const older = await tx.expenseReceipt.findMany({ where: { messId: tenant.messId, expense: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: MAX_UNSAVED_RECEIPTS - 1, select: { id: true } });
        if (older.length) await tx.expenseReceipt.deleteMany({ where: { messId: tenant.messId, id: { in: older.map((r) => r.id) }, expense: null } });
        return tx.expenseReceipt.create({ data: { messId: tenant.messId, mimeType: photo.mimeType, sha256, data: new Uint8Array(photo.data), createdBy: actor.userId }, select: { id: true } });
      });
      const used = await prisma.expense.findFirst({ where: { messId: tenant.messId, voidedAt: null, receipt: { sha256 } }, select: { id: true } });
      const result = { receiptId: receipt.id, duplicateExpenseId: used?.id ?? null };
      const duplicate = used ? ["This exact photo is already saved with an expense."] : [];

      const refuse = (why: string): ReceiptScanResponse => ({ ...result, status: "FAILED", draft: emptyDraft(), fields: { vendor: "MISSING", spentOn: "MISSING", totalPaise: "MISSING", paymentMethod: "MISSING" }, warnings: [...duplicate, why] });

      // A photo nobody could read (smeared, blank, far too dark or small) is turned away before any reading, by the
      // local engine or a model, so noise is never read into values.
      if (!(await assessPhoto(photo.data)).readable) return refuse(UNREADABLE_MESSAGE);

      // The free local reading comes first. The model (paid) is a fallback, asked only when the local reading cannot be
      // verified; a sideways photo is left to it, so turned copies are only tried here when there is no model.
      const local = await readLocally(deps.ocr, photo.data, async () => !deps.vision).then(
        (read) => ({ ...read, error: null }),
        (error: unknown) => ({ text: "", confidence: 0, lines: undefined, error }),
      );
      if (local.error) deps.logger?.warn({ err: local.error, messId: tenant.messId, bytes: photo.data.length }, "Receipt OCR failed");
      // Only the lines the engine was sure of, word by word, are read for values.
      let reliable = reliableRead(local);
      let confidence = local.confidence;
      let readable = reliable.text.replace(/\s/g, "").length >= 10;
      let parsed: ReceiptDraft = readable ? parseReceipt(reliable.text, reliable.gapBefore) : emptyDraft();

      // Rescue pass: a reading that does not add up (or lost lines) gets one more try on a copy with the background
      // cropped away and a tilted page straightened. The new reading is used only if it is clearly the better one:
      // it must add up, and the first must not. Clean photos never get here, so they pay nothing.
      if (!local.error && !(readable && reliable.dropped.length === 0 && reconciles(parsed))) {
        const flat = await rectifyReceipt(photo.data);
        if (flat) {
          const second = await readFlat(deps.ocr, flat);
          if (second) {
            const again = reliableRead(second);
            const secondText = again.text.replace(/\s/g, "").length >= 10;
            const next = secondText ? parseReceipt(again.text, again.gapBefore) : emptyDraft();
            const firstAddsUp = readable && reconciles(parsed);
            if (reconciles(next) && (!firstAddsUp || again.dropped.length < reliable.dropped.length)) {
              reliable = again;
              confidence = second.confidence;
              readable = secondText;
              parsed = next;
            }
          }
        }
      }
      // Verified locally: every line was read with confidence and the bill adds up (or is a clearly read total alone).
      const verified =
        !local.error && readable && reliable.dropped.length === 0 && (reconciles(parsed) || (parsed.lines.length === 0 && parsed.totalPaise !== null && confidence >= SURE_TOTAL_ONLY));
      let model: ReceiptDraft | null = null;
      if (!verified && deps.vision) {
        try {
          model = await readWithModel(deps.vision, await forModel(photo.data));
        } catch (err) {
          deps.logger?.warn({ err, messId: tenant.messId }, "Receipt model reading failed");
        }
      }
      // A busy OCR queue only matters when nothing else read the photo.
      if (!model && local.error instanceof AppError) throw local.error;
      if (!model && !readable) return refuse(local.error ? (local.error instanceof Error && /timed out/i.test(local.error.message) ? ENGINE_SLOW_MESSAGE : ENGINE_FAILED_MESSAGE) : UNREADABLE_MESSAGE);

      if (!model && readable && deps.structurer && (parsed.totalPaise === null || parsed.spentOn === null || parsed.vendor === null || parsed.lines.length === 0)) {
        const laidOut = await structureWithModel(deps.structurer, reliable.text);
        if (laidOut) parsed = fillGaps(parsed, laidOut);
      }
      const draft = mergeDrafts(parsed, model, confidence, reliable.text);

      // Without a model to cross-check, a reading is kept only if it adds up: the items and tax make the total, or
      // (a bill with no item lines) a total read cleanly on a clearly legible photo. Anything else is blank.
      if (!model) {
        const cleanTotalOnly = draft.lines.length === 0 && draft.totalPaise !== null && reliable.dropped.length === 0 && confidence >= SURE_TOTAL_ONLY;
        if (!reconciles(draft) && !cleanTotalOnly) return refuse(UNREADABLE_MESSAGE);
      }

      // Nothing usable (no total, no item, no date) is not a partial reading: it is an unreadable bill.
      if (draft.totalPaise === null && draft.lines.length === 0 && draft.spentOn === null) return refuse(UNREADABLE_MESSAGE);

      // What the engine saw but was not sure of stays blank, and the person is told what it was.
      const unread = new Set(draft.unread);
      for (const line of reliable.dropped) {
        const hint = UNREAD_HINTS.find(([, re]) => re.test(line));
        if (hint && isBlank(draft, hint[0])) unread.add(hint[0]);
        // A tax line that was lost may have been half of the tax (CGST without SGST): a partial figure is not kept.
        if (UNREAD_HINTS[1]![1].test(line) && draft.taxPaise !== null) {
          draft.taxPaise = null;
          unread.add("taxPaise");
        }
      }
      draft.unread = [...unread].filter((f) => isBlank(draft, f));

      // A date that cannot be right (in the future, or over a year old) is shown for checking.
      if (draft.spentOn !== null && (draft.spentOn > todayOf(deps.clock) || draft.spentOn < yearAgo(deps.clock)) && !draft.check.includes("spentOn")) draft.check = [...draft.check, "spentOn"];

      const warnings = [...duplicate];
      const poor = !model && local.confidence < 60;
      if (poor) warnings.push("The photo is hard to read. Check every value.");
      if (draft.unread.length) warnings.push(`Could not be read clearly, so left blank: ${draft.unread.map((f) => FIELD_WORDS[f]).join(", ")}. Please enter ${draft.unread.length > 1 ? "them" : "it"} yourself, or upload a sharper photo.`);
      const expected: ReceiptField[] = ["vendor", "spentOn", "totalPaise", "lines"];
      const missing = expected.filter((f) => isBlank(draft, f) && !draft.unread.includes(f)).map((f) => FIELD_WORDS[f]);
      if (missing.length) warnings.push(`Not found on the receipt: ${missing.join(", ")}.`);
      if (draft.check.length) warnings.push(`Please check: ${draft.check.map((f) => FIELD_WORDS[f]).join(", ")}.`);
      if (draft.currency === null) warnings.push("The currency is not clear from the receipt. Choose it before saving.");
      if (draft.totalPaise !== null && draft.lines.length && !reconciles(draft)) warnings.push("The items read do not add up to the total.");
      // What the form marks: unread (on the bill, not readable), check (read with doubt), missing (not on the bill).
      const fields: ReceiptFieldFlags = {};
      const fieldValues: [ReceiptField, boolean][] = [["vendor", true], ["spentOn", true], ["totalPaise", true], ["paymentMethod", true], ["currency", true], ["taxPaise", false], ["invoiceNumber", false], ["gstin", false], ["lines", false]];
      for (const [field, flagWhenMissing] of fieldValues) {
        if (draft.unread.includes(field)) fields[field] = "UNREAD";
        else if (draft.check.includes(field) && !isBlank(draft, field)) fields[field] = "CHECK";
        else if (flagWhenMissing && isBlank(draft, field)) fields[field] = "MISSING";
        else if (poor && !isBlank(draft, field)) fields[field] = "CHECK";
      }
      return { ...result, status: poor || draft.totalPaise === null || draft.unread.length ? "LOW_QUALITY" : "OK", draft, fields, warnings };
    },

    async image(tenant: TenantContext, receiptId: string): Promise<{ mimeType: string; data: Buffer }> {
      const row = UUID.test(receiptId) ? await prisma.expenseReceipt.findUnique({ where: { messId_id: { messId: tenant.messId, id: receiptId } }, select: { mimeType: true, data: true } }) : null;
      if (!row) throw AppError.notFound("Receipt not found");
      return { mimeType: row.mimeType, data: Buffer.from(row.data) };
    },

    async list(tenant: TenantContext, q: ExpensesQuery): Promise<ExpenseListResponse> {
      const where: Prisma.ExpenseWhereInput = {
        messId: tenant.messId,
        ...(q.from || q.to ? { spentOn: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
        ...(q.category ? { category: q.category } : {}),
        ...(q.vendor ? { vendor: { contains: q.vendor, mode: "insensitive" } } : {}),
      };
      const [rows, sums] = await Promise.all([
        prisma.expense.findMany({ where, orderBy: [{ spentOn: "desc" }, { id: "desc" }], take: 201, select: SELECT }),
        prisma.expense.groupBy({ by: ["currency"], where: { ...where, voidedAt: null }, _sum: { totalPaise: true }, _count: { _all: true } }),
      ]);
      const rupeeTotal = Number(sums.find((g) => g.currency === "INR")?._sum.totalPaise ?? 0);
      return { items: rows.slice(0, 200).map(view), totalPaise: rupeeTotal, foreign: foreignTotals(sums), truncated: rows.length > 200 };
    },

    /** The saved, unvoided expenses matching the filters, item by item, for the CSV and Excel exports. */
    async exportBills(tenant: TenantContext, q: ExpensesQuery): Promise<ExportBill[]> {
      const rows = await prisma.expense.findMany({
        where: {
          messId: tenant.messId,
          voidedAt: null,
          ...(q.from || q.to ? { spentOn: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } } : {}),
          ...(q.category ? { category: q.category } : {}),
          ...(q.vendor ? { vendor: { contains: q.vendor, mode: "insensitive" } } : {}),
        },
        orderBy: [{ spentOn: "asc" }, { id: "asc" }],
        take: EXPORT_MAX_BILLS + 1,
        select: { ...SELECT, lines: { orderBy: { position: "asc" }, select: { name: true, quantityMilli: true, unitPricePaise: true, amountPaise: true } } },
      });
      if (rows.length > EXPORT_MAX_BILLS) throw new AppError(413, "EXPORT_TOO_LARGE", `That is more than ${EXPORT_MAX_BILLS} expenses. Choose a shorter period`);
      return rows.map((e) => ({
        id: e.id, vendor: e.vendor, spentOn: day(e.spentOn), category: e.category, paymentMethod: e.paymentMethod, currency: e.currency as ExpenseCurrency,
        totalPaise: Number(e.totalPaise), taxPaise: Number(e.taxPaise), notes: e.notes, hasReceipt: e.receiptId !== null,
        lines: e.lines.map((l) => ({ name: l.name, quantityMilli: l.quantityMilli === null ? null : Number(l.quantityMilli), unitPricePaise: l.unitPricePaise === null ? null : Number(l.unitPricePaise), amountPaise: Number(l.amountPaise) })),
      }));
    },

    async summary(tenant: TenantContext, month: string | undefined): Promise<ExpenseSummaryResponse> {
      const of = month ?? (await readMessToday(prisma, tenant.messId, options)).businessDate.slice(0, 7);
      const from = toDate(`${of}-01`);
      const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
      const where = { messId: tenant.messId, voidedAt: null, spentOn: { gte: from, lt: to } };
      const [groups, others] = await Promise.all([
        prisma.expense.groupBy({ by: ["category"], where: { ...where, currency: "INR" }, _sum: { totalPaise: true }, _count: { _all: true } }),
        prisma.expense.groupBy({ by: ["currency"], where: { ...where, currency: { not: "INR" } }, _sum: { totalPaise: true }, _count: { _all: true } }),
      ]);
      const byCategory = groups.map((g) => ({ category: g.category, totalPaise: Number(g._sum.totalPaise ?? 0), count: g._count._all })).sort((a, b) => b.totalPaise - a.totalPaise);
      return { month: of, totalPaise: byCategory.reduce((a, c) => a + c.totalPaise, 0), count: byCategory.reduce((a, c) => a + c.count, 0), byCategory, foreign: foreignTotals(others) };
    },

    /** `allowFuture` is for the demo-data import only (a demo month ahead of today); no route passes it. */
    async create(tenant: TenantContext, input: CreateExpenseRequest, actor: Actor, allowFuture = false): Promise<ExpenseDetailView> {
      await check(tenant.messId, input, allowFuture);
      const id = await prisma.$transaction(async (tx) => {
        // One at a time per mess, so two submissions of the same receipt cannot both pass the duplicate check.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`expense:${tenant.messId}`}, 0))`;
        if (input.receiptId) {
          const receipt = await tx.expenseReceipt.findUnique({ where: { messId_id: { messId: tenant.messId, id: input.receiptId } }, select: { sha256: true, expense: { select: { id: true } } } });
          if (!receipt) throw AppError.notFound("Receipt not found");
          if (receipt.expense) throw AppError.conflict("RECEIPT_ALREADY_USED", "This receipt photo is already saved with an expense");
          const same = await tx.expense.findFirst({ where: { messId: tenant.messId, voidedAt: null, receipt: { sha256: receipt.sha256 } }, select: { id: true } });
          if (same && !input.allowDuplicate) throw new AppError(409, "POSSIBLE_DUPLICATE", "This receipt was already saved", { expenseId: same.id });
        }
        const twin = input.allowDuplicate ? null : await duplicateOf(tx, tenant.messId, input);
        if (twin) throw new AppError(409, "POSSIBLE_DUPLICATE", "An expense with this vendor, date and total already exists", { expenseId: twin.id });
        const created = await tx.expense.create({
          data: {
            messId: tenant.messId, vendor: input.vendor, spentOn: toDate(input.spentOn), category: input.category, paymentMethod: input.paymentMethod, currency: input.currency,
            totalPaise: BigInt(input.totalPaise), taxPaise: BigInt(input.taxPaise), notes: input.notes, invoiceNumber: input.invoiceNumber, gstin: input.gstin, receiptId: input.receiptId, createdBy: actor.userId,
          },
          select: { id: true },
        });
        if (input.lines.length) await tx.expenseLine.createMany({ data: input.lines.map((l, i) => ({ ...lineData(tenant.messId, l, i), expenseId: created.id })) });
        await revise(tx, tenant.messId, created.id, 1, "CREATED", [`Added ${money(input.currency, input.totalPaise)} paid to ${input.vendor}`], actor);
        await audit(tx, "expense.created", tenant, actor, created.id, { vendor: input.vendor, totalPaise: input.totalPaise, currency: input.currency, spentOn: input.spentOn });
        return created.id;
      });
      return get(tenant, id);
    },

    async update(tenant: TenantContext, id: string, input: UpdateExpenseRequest, actor: Actor): Promise<ExpenseDetailView> {
      await check(tenant.messId, input);
      await prisma.$transaction(async (tx) => {
        // Same lock as create, so a correction cannot race a new expense past the duplicate check.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`expense:${tenant.messId}`}, 0))`;
        const before = await lock(tx, tenant.messId, id);
        if (before.version !== input.expectedVersion) throw AppError.conflict("EXPENSE_CHANGED", "This expense was changed meanwhile. Reload and try again");
        const lines = await tx.expenseLine.findMany({ where: { messId: tenant.messId, expenseId: id }, orderBy: { position: "asc" } });
        // Asked only when the correction CHANGES what identifies it, not on every later edit of a confirmed twin.
        const identityChanged = before.vendor.toLowerCase() !== input.vendor.toLowerCase() || day(before.spentOn) !== input.spentOn || before.currency !== input.currency || Number(before.totalPaise) !== input.totalPaise;
        if (identityChanged && !input.allowDuplicate) {
          const twin = await duplicateOf(tx, tenant.messId, input, id);
          if (twin) throw new AppError(409, "POSSIBLE_DUPLICATE", "An expense with this vendor, date and total already exists", { expenseId: twin.id });
        }
        const kept = new Map(input.lines.filter((l) => l.id).map((l) => [l.id!, l]));
        // Each line once: a repeated id would pass the total check twice and be stored once.
        if (kept.size !== input.lines.filter((l) => l.id).length) throw AppError.badRequest("An item is listed twice");
        if ([...kept.keys()].some((lineId) => !lines.some((l) => l.id === lineId))) throw AppError.badRequest("An item does not belong to this expense");
        for (const line of lines.filter((l) => l.stockMovementId)) {
          const next = kept.get(line.id);
          const same = next && next.name === line.name && next.amountPaise === Number(line.amountPaise) && (next.quantity === null ? null : parseQuantity(next.quantity)) === (line.quantityMilli === null ? null : Number(line.quantityMilli));
          if (!same) throw AppError.conflict("LINE_ALREADY_STOCKED", `"${line.name}" is already in inventory and cannot be changed or removed here`);
        }
        await tx.expense.update({
          where: { messId_id: { messId: tenant.messId, id } },
          data: { vendor: input.vendor, spentOn: toDate(input.spentOn), category: input.category, paymentMethod: input.paymentMethod, currency: input.currency, totalPaise: BigInt(input.totalPaise), taxPaise: BigInt(input.taxPaise), notes: input.notes, invoiceNumber: input.invoiceNumber, gstin: input.gstin, version: before.version + 1 },
        });
        await tx.expenseLine.deleteMany({ where: { messId: tenant.messId, expenseId: id, id: { notIn: [...kept.keys()] } } });
        for (const [i, l] of input.lines.entries()) {
          if (l.id) await tx.expenseLine.update({ where: { id: l.id }, data: lineData(tenant.messId, l, i) });
          else await tx.expenseLine.create({ data: { ...lineData(tenant.messId, l, i), expenseId: id } });
        }

        const changes: string[] = [];
        const note = (label: string, was: string, now: string) => was !== now && changes.push(`${label}: ${was || "empty"} → ${now || "empty"}`);
        note("Vendor", before.vendor, input.vendor);
        note("Date", day(before.spentOn), input.spentOn);
        note("Category", EXPENSE_CATEGORY_LABELS[before.category], EXPENSE_CATEGORY_LABELS[input.category]);
        note("Paid by", EXPENSE_PAYMENT_LABELS[before.paymentMethod], EXPENSE_PAYMENT_LABELS[input.paymentMethod]);
        note("Currency", before.currency, input.currency);
        note("Total", money(before.currency, before.totalPaise), money(input.currency, input.totalPaise));
        note("Tax", money(before.currency, before.taxPaise), money(input.currency, input.taxPaise));
        note("Notes", before.notes ?? "", input.notes ?? "");
        note("Invoice number", before.invoiceNumber ?? "", input.invoiceNumber ?? "");
        note("GSTIN", before.gstin ?? "", input.gstin ?? "");
        const describe = (currency: string, name: string, qty: number | null, amount: number) => `${name}${qty === null ? "" : ` × ${formatQuantity(qty)}`} ${money(currency, amount)}`;
        note(
          "Items",
          lines.map((l) => describe(before.currency, l.name, l.quantityMilli === null ? null : Number(l.quantityMilli), Number(l.amountPaise))).join("; "),
          input.lines.map((l) => describe(input.currency, l.name, l.quantity === null ? null : parseQuantity(l.quantity), l.amountPaise)).join("; "),
        );
        await revise(tx, tenant.messId, id, before.version + 1, "EDITED", changes, actor);
        await audit(tx, "expense.updated", tenant, actor, id, { vendor: input.vendor, totalPaise: input.totalPaise, previousTotalPaise: Number(before.totalPaise) });
      });
      return get(tenant, id);
    },

    async void(tenant: TenantContext, id: string, reason: string, actor: Actor): Promise<ExpenseDetailView> {
      await prisma.$transaction(async (tx) => {
        const before = await lock(tx, tenant.messId, id);
        await tx.expense.update({ where: { messId_id: { messId: tenant.messId, id } }, data: { voidedAt: new Date(), voidedBy: actor.userId, voidReason: reason, version: before.version + 1 } });
        await revise(tx, tenant.messId, id, before.version + 1, "VOIDED", [`Voided: ${reason}`], actor);
        await audit(tx, "expense.voided", tenant, actor, id, { vendor: before.vendor, totalPaise: Number(before.totalPaise), reason });
      });
      return get(tenant, id);
    },

    /** Adds one grocery line to inventory as a purchase, once. */
    async stock(tenant: TenantContext, id: string, lineId: string, input: StockExpenseLineRequest, actor: Actor): Promise<ExpenseDetailView> {
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      await prisma.$transaction(async (tx) => {
        const expense = await lock(tx, tenant.messId, id);
        if (!GROCERY_CATEGORIES.has(expense.category)) throw AppError.conflict("NOT_A_GROCERY_EXPENSE", "Only grocery, vegetable and dairy purchases go to inventory");
        const line = UUID.test(lineId) ? await tx.expenseLine.findFirst({ where: { id: lineId, messId: tenant.messId, expenseId: id } }) : null;
        if (!line) throw AppError.notFound("Item not found");
        if (line.stockMovementId) throw AppError.conflict("ALREADY_STOCKED", "This item is already in inventory");
        // A voided expense keeps its stock (nothing is reversed behind anyone's back), so entering the same purchase
        // again must not add it a second time without the person saying so.
        if (!input.confirmRepeat) {
          const earlier = await tx.expenseLine.findFirst({
            where: {
              messId: tenant.messId,
              stockMovementId: { not: null },
              name: { equals: line.name, mode: "insensitive" },
              expense: {
                voidedAt: { not: null },
                OR: [
                  { spentOn: expense.spentOn, vendor: { equals: expense.vendor, mode: "insensitive" } },
                  ...(expense.receiptId ? [{ receipt: { sha256: (await tx.expenseReceipt.findUniqueOrThrow({ where: { messId_id: { messId: tenant.messId, id: expense.receiptId } }, select: { sha256: true } })).sha256 } }] : []),
                ],
              },
            },
            select: { expenseId: true },
          });
          if (earlier) throw new AppError(409, "STOCKED_BEFORE_VOID", "This purchase was already added to stock from a voided expense", { expenseId: earlier.expenseId });
        }
        const occurredOn = day(expense.spentOn);
        if (occurredOn < addDays(businessDate, -INVENTORY_LIMITS.maxDaysBack)) throw new AppError(400, "STOCK_DATE_TOO_OLD", `Only purchases from the last ${INVENTORY_LIMITS.maxDaysBack} days can be added to stock`);
        const movementId = await recordStockInTx(
          tx,
          tenant,
          input.itemId,
          { kind: "PURCHASE", quantity: input.quantity, occurredOn, expiresOn: input.expiresOn ?? null, costPaise: expense.currency === "INR" ? Number(line.amountPaise) : null, supplier: expense.vendor, reason: `Expense: ${line.name}`.slice(0, 300) },
          actor,
        );
        await tx.expenseLine.update({ where: { id: line.id }, data: { stockMovementId: movementId } });
        await tx.expense.update({ where: { messId_id: { messId: tenant.messId, id } }, data: { version: expense.version + 1 } });
        await revise(tx, tenant.messId, id, expense.version + 1, "STOCKED", [`Added "${line.name}" to inventory (${input.quantity})`], actor);
        await audit(tx, "expense.stock_added", tenant, actor, id, { item: line.name, quantity: input.quantity });
      });
      return get(tenant, id);
    },
  };
}

export type ExpenseService = ReturnType<typeof createExpenseService>;
