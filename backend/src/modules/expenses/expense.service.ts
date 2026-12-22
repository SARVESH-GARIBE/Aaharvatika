import { createHash } from "node:crypto";
import {
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_LIMITS,
  EXPENSE_PAYMENT_LABELS,
  formatQuantity,
  INVENTORY_LIMITS,
  parseQuantity,
  type CreateExpenseRequest,
  type ExpenseDetailView,
  type ExpenseListResponse,
  type ExpensesQuery,
  type ExpenseSummaryResponse,
  type ExpenseView,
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
import type { OcrEngine } from "./receipt-ocr.js";
import { amountInText, appearsInText, dateInText, parseReceipt, structureWithModel } from "./receipt-parser.js";

const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const todayOf = (clock?: () => Date) => istDay(clock?.() ?? new Date());
const yearAgo = (clock?: () => Date) => istDay(new Date((clock?.() ?? new Date()).getTime() - 366 * 86_400_000));

/**
 * The mess's expenses (messwala only). Nothing read from a receipt is saved until a person submits the reviewed form.
 * Expenses are never deleted: they are corrected (with an append-only history) or voided. Adding a purchase line to
 * inventory happens in the same transaction that marks the line, so it cannot be added twice. The students' billing
 * ledger is not touched anywhere here.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = () => AppError.notFound("Expense not found");
const GROCERY_CATEGORIES = new Set(["GROCERY", "VEGETABLES", "DAIRY"]);
const day = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
const rupees = (paise: number | bigint) => `₹${(Number(paise) / 100).toFixed(2)}`;

const SELECT = { id: true, vendor: true, spentOn: true, category: true, paymentMethod: true, totalPaise: true, taxPaise: true, notes: true, receiptId: true, voidedAt: true, voidReason: true, version: true, createdAt: true } as const;
type Row = Prisma.ExpenseGetPayload<{ select: typeof SELECT }>;
const view = (e: Row): ExpenseView => ({
  id: e.id, vendor: e.vendor, spentOn: day(e.spentOn), category: e.category, paymentMethod: e.paymentMethod, totalPaise: Number(e.totalPaise), taxPaise: Number(e.taxPaise),
  notes: e.notes, hasReceipt: e.receiptId !== null, voided: e.voidedAt !== null, version: e.version, createdAt: e.createdAt.toISOString(),
});

/** JPEG or PNG by content (not by what the client claims), with sane dimensions. */
export function checkImage(data: Buffer, mimeType: string): void {
  const bad = () => new AppError(400, "INVALID_IMAGE", "That is not a readable JPEG or PNG photo");
  let width = 0;
  let height = 0;
  if (mimeType === "image/png" && data.length > 24 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    width = data.readUInt32BE(16);
    height = data.readUInt32BE(20);
  } else if (mimeType === "image/jpeg" && data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    for (let i = 2; i + 9 < data.length && data[i] === 0xff; ) {
      const marker = data[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        height = data.readUInt16BE(i + 5);
        width = data.readUInt16BE(i + 7);
        break;
      }
      i += 2 + data.readUInt16BE(i + 2);
    }
  }
  if (width < 1 || height < 1 || width > 8000 || height > 8000) throw bad();
}

type Input = Omit<CreateExpenseRequest, "receiptId">;

/** Photos scanned but never saved with an expense: kept a day at most, and only the newest few per mess. */
export const MAX_UNSAVED_RECEIPTS = 10;
const UNSAVED_RECEIPT_MS = 86_400_000;
export async function purgeAbandonedReceipts(db: Prisma.TransactionClient | PrismaClient, now = new Date(), messId?: string): Promise<number> {
  const { count } = await db.expenseReceipt.deleteMany({ where: { ...(messId ? { messId } : {}), expense: null, createdAt: { lt: new Date(now.getTime() - UNSAVED_RECEIPT_MS) } } });
  return count;
}

export function createExpenseService(
  prisma: PrismaClient,
  deps: { ocr: OcrEngine; structurer?: AssistantModel | null; clock?: () => Date; logger?: Logger },
) {
  const options = deps.clock ? { clock: deps.clock } : {};

  async function check(messId: string, input: Input): Promise<void> {
    const { businessDate } = await readMessToday(prisma, messId, options);
    if (input.spentOn > businessDate) throw new AppError(400, "EXPENSE_DATE_IN_FUTURE", "An expense cannot be dated in the future");
    if (input.spentOn < addDays(businessDate, -EXPENSE_LIMITS.maxDaysBack)) throw new AppError(400, "EXPENSE_DATE_TOO_OLD", "That date is more than two years old");
    if (input.taxPaise > input.totalPaise) throw AppError.badRequest("Tax cannot be more than the total", { field: "taxPaise" });
    if (input.lines.length && !input.acknowledgeTotalMismatch) {
      const sum = input.lines.reduce((a, l) => a + l.amountPaise, 0);
      const close = (value: number) => Math.abs(value - input.totalPaise) <= EXPENSE_LIMITS.totalTolerancePaise;
      // Item prices may or may not already include the tax.
      if (!close(sum + input.taxPaise) && !close(sum)) throw new AppError(409, "TOTAL_MISMATCH", "The items and tax do not add up to the total", { itemsPaise: sum });
    }
  }

  /** The same vendor, day and total, among expenses that count. */
  const duplicateOf = (tx: Prisma.TransactionClient, messId: string, input: Input, exceptId?: string) =>
    tx.expense.findFirst({
      where: { messId, voidedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}), spentOn: toDate(input.spentOn), totalPaise: BigInt(input.totalPaise), vendor: { equals: input.vendor, mode: "insensitive" } },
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
      const data = Buffer.from(input.data, "base64");
      if (data.length > EXPENSE_LIMITS.maxImageBytes) throw new AppError(413, "IMAGE_TOO_LARGE", "The photo is too large");
      checkImage(data, input.mimeType);
      const sha256 = createHash("sha256").update(data).digest("hex");
      // Same lock as create, so a photo being attached is never removed underneath it.
      const receipt = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`expense:${tenant.messId}`}, 0))`;
        await purgeAbandonedReceipts(tx, new Date(), tenant.messId);
        const older = await tx.expenseReceipt.findMany({ where: { messId: tenant.messId, expense: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: MAX_UNSAVED_RECEIPTS - 1, select: { id: true } });
        if (older.length) await tx.expenseReceipt.deleteMany({ where: { messId: tenant.messId, id: { in: older.map((r) => r.id) }, expense: null } });
        return tx.expenseReceipt.create({ data: { messId: tenant.messId, mimeType: input.mimeType, sha256, data: new Uint8Array(data), createdBy: actor.userId }, select: { id: true } });
      });
      const used = await prisma.expense.findFirst({ where: { messId: tenant.messId, voidedAt: null, receipt: { sha256 } }, select: { id: true } });

      const nothing: ReceiptDraft = { vendor: null, spentOn: null, taxPaise: null, totalPaise: null, paymentMethod: null, lines: [] };
      const result = { receiptId: receipt.id, duplicateExpenseId: used?.id ?? null };
      const failed = (warning: string): ReceiptScanResponse => ({ ...result, status: "FAILED", draft: nothing, fields: { vendor: "MISSING", spentOn: "MISSING", totalPaise: "MISSING", paymentMethod: "MISSING" }, warnings: [warning] });
      let ocr: { text: string; confidence: number };
      try {
        ocr = await deps.ocr.recognize(data);
      } catch (err) {
        if (err instanceof AppError) throw err;
        deps.logger?.warn({ err, messId: tenant.messId, bytes: data.length }, "Receipt OCR failed");
        const slow = err instanceof Error && /timed out/i.test(err.message);
        return failed(`${slow ? "Reading the photo took too long." : "The photo could not be read."} Enter the details yourself; the photo will be kept with the expense.`);
      }
      if (ocr.text.replace(/\s/g, "").length < 10) {
        return failed("No text was found. Retake the photo in good light with the whole receipt in view, or enter the details yourself.");
      }
      const rules = parseReceipt(ocr.text);
      let draft: ReceiptDraft = rules;
      const guessed = new Set<ReceiptField>();
      // The model only fills what the rules left empty, and only with values that can be found in the OCR text.
      if (deps.structurer && (rules.totalPaise === null || rules.spentOn === null || rules.vendor === null || rules.lines.length === 0)) {
        const ai = await structureWithModel(deps.structurer, ocr.text);
        if (ai) {
          draft = { ...rules, lines: rules.lines.length ? rules.lines : ai.lines };
          if (rules.vendor === null && ai.vendor && appearsInText(ocr.text, ai.vendor)) (draft.vendor = ai.vendor, guessed.add("vendor"));
          if (rules.totalPaise === null && ai.totalPaise && amountInText(ocr.text, ai.totalPaise)) (draft.totalPaise = ai.totalPaise, guessed.add("totalPaise"));
          if (rules.taxPaise === null && ai.taxPaise && amountInText(ocr.text, ai.taxPaise)) (draft.taxPaise = ai.taxPaise, guessed.add("taxPaise"));
          if (rules.spentOn === null && ai.spentOn && dateInText(ocr.text, ai.spentOn)) (draft.spentOn = ai.spentOn, guessed.add("spentOn"));
        }
      }

      const warnings: string[] = [];
      const fields: ReceiptFieldFlags = {};
      const hard = ocr.confidence < 60;
      if (hard) warnings.push("The photo is hard to read. Check every value.");
      const letters = (draft.vendor?.match(/[A-Za-z]/g)?.length ?? 0) / Math.max(1, draft.vendor?.replace(/\s/g, "").length ?? 1);
      if (draft.vendor === null) fields.vendor = "MISSING";
      else if (hard || guessed.has("vendor") || letters < 0.8) fields.vendor = "CHECK";
      if (draft.spentOn === null) fields.spentOn = "MISSING";
      else if (hard || guessed.has("spentOn") || draft.spentOn > todayOf(deps.clock) || draft.spentOn < yearAgo(deps.clock)) fields.spentOn = "CHECK";
      if (draft.totalPaise === null) fields.totalPaise = "MISSING";
      else if (hard || guessed.has("totalPaise")) fields.totalPaise = "CHECK";
      if (draft.taxPaise !== null && (hard || guessed.has("taxPaise"))) fields.taxPaise = "CHECK";
      if (draft.paymentMethod === null) fields.paymentMethod = "MISSING";
      else if (hard) fields.paymentMethod = "CHECK";
      const sum = draft.lines.reduce((a, l) => a + l.amountPaise, 0);
      if (draft.totalPaise !== null && draft.lines.length && Math.abs(sum + (draft.taxPaise ?? 0) - draft.totalPaise) > EXPENSE_LIMITS.totalTolerancePaise && Math.abs(sum - draft.totalPaise) > EXPENSE_LIMITS.totalTolerancePaise) {
        warnings.push("The items read do not add up to the total.");
        fields.totalPaise ??= "CHECK";
      }
      if (draft.totalPaise === null) warnings.push("The total was not found.");
      if (draft.spentOn === null) warnings.push("The date was not found.");
      else if (fields.spentOn === "CHECK" && (draft.spentOn > todayOf(deps.clock) || draft.spentOn < yearAgo(deps.clock))) warnings.push("The date read looks wrong. Check it.");
      if (guessed.size) warnings.push("Some values were laid out by the assistant from the receipt text. Check them.");
      return { ...result, status: hard || draft.totalPaise === null ? "LOW_QUALITY" : "OK", draft, fields, warnings };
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
      const [rows, sum] = await Promise.all([
        prisma.expense.findMany({ where, orderBy: [{ spentOn: "desc" }, { id: "desc" }], take: 201, select: SELECT }),
        prisma.expense.aggregate({ where: { ...where, voidedAt: null }, _sum: { totalPaise: true } }),
      ]);
      return { items: rows.slice(0, 200).map(view), totalPaise: Number(sum._sum.totalPaise ?? 0), truncated: rows.length > 200 };
    },

    async summary(tenant: TenantContext, month: string | undefined): Promise<ExpenseSummaryResponse> {
      const of = month ?? (await readMessToday(prisma, tenant.messId, options)).businessDate.slice(0, 7);
      const from = toDate(`${of}-01`);
      const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
      const groups = await prisma.expense.groupBy({ by: ["category"], where: { messId: tenant.messId, voidedAt: null, spentOn: { gte: from, lt: to } }, _sum: { totalPaise: true }, _count: { _all: true } });
      const byCategory = groups.map((g) => ({ category: g.category, totalPaise: Number(g._sum.totalPaise ?? 0), count: g._count._all })).sort((a, b) => b.totalPaise - a.totalPaise);
      return { month: of, totalPaise: byCategory.reduce((a, c) => a + c.totalPaise, 0), count: byCategory.reduce((a, c) => a + c.count, 0), byCategory };
    },

    async create(tenant: TenantContext, input: CreateExpenseRequest, actor: Actor): Promise<ExpenseDetailView> {
      await check(tenant.messId, input);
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
            messId: tenant.messId, vendor: input.vendor, spentOn: toDate(input.spentOn), category: input.category, paymentMethod: input.paymentMethod,
            totalPaise: BigInt(input.totalPaise), taxPaise: BigInt(input.taxPaise), notes: input.notes, receiptId: input.receiptId, createdBy: actor.userId,
          },
          select: { id: true },
        });
        if (input.lines.length) await tx.expenseLine.createMany({ data: input.lines.map((l, i) => ({ ...lineData(tenant.messId, l, i), expenseId: created.id })) });
        await revise(tx, tenant.messId, created.id, 1, "CREATED", [`Added ${rupees(input.totalPaise)} paid to ${input.vendor}`], actor);
        await audit(tx, "expense.created", tenant, actor, created.id, { vendor: input.vendor, totalPaise: input.totalPaise, spentOn: input.spentOn });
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
        const identityChanged = before.vendor.toLowerCase() !== input.vendor.toLowerCase() || day(before.spentOn) !== input.spentOn || Number(before.totalPaise) !== input.totalPaise;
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
          data: { vendor: input.vendor, spentOn: toDate(input.spentOn), category: input.category, paymentMethod: input.paymentMethod, totalPaise: BigInt(input.totalPaise), taxPaise: BigInt(input.taxPaise), notes: input.notes, version: before.version + 1 },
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
        note("Total", rupees(before.totalPaise), rupees(input.totalPaise));
        note("Tax", rupees(before.taxPaise), rupees(input.taxPaise));
        note("Notes", before.notes ?? "", input.notes ?? "");
        const describe = (name: string, qty: number | null, amount: number) => `${name}${qty === null ? "" : ` × ${formatQuantity(qty)}`} ${rupees(amount)}`;
        note(
          "Items",
          lines.map((l) => describe(l.name, l.quantityMilli === null ? null : Number(l.quantityMilli), Number(l.amountPaise))).join("; "),
          input.lines.map((l) => describe(l.name, l.quantity === null ? null : parseQuantity(l.quantity), l.amountPaise)).join("; "),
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
          { kind: "PURCHASE", quantity: input.quantity, occurredOn, expiresOn: input.expiresOn ?? null, costPaise: Number(line.amountPaise), supplier: expense.vendor, reason: `Expense: ${line.name}`.slice(0, 300) },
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
