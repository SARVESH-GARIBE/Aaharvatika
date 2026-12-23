import type { TodayPaymentsResponse } from "@aaharvatika/shared";
import {
  MANUALLY_REVERSIBLE_TYPES,
  MAX_BACKDATE_DAYS,
  POSSIBLE_DUPLICATE_WINDOW_MINUTES,
  type AccountDetailResponse,
  type AccountListResponse,
  type AccountMemberStatus,
  type AccountSummary,
  type LedgerAdjustmentRequest,
  type LedgerEntryResponse,
  type LedgerEntryView,
  type PaymentCheckRequest,
  type PaymentCheckResponse,
  type PaymentView,
  type RecentLedgerResponse,
  type RecordPaymentRequest,
  type RecordPaymentResponse,
  type RecordRefundRequest,
  type RecordRefundResponse,
  type RefundView,
  type ReverseEntryRequest,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import type { Actor } from "../mess/mess.service.js";
import { lockAccount, readMessToday, withBillingTx, type BillingOptions, type Tx } from "./billing-tx.js";
import { lockPostingCycle } from "./periods.js";
import { requestHash, uuidv7 } from "./idempotency.js";
import { paiseToJson } from "./money.js";

/**
 * Payments & Billing · M4b: accounts, manual payments, refunds, adjustments and reversals.
 *
 * Every write: one transaction → L0 (mess row KEY SHARE, withBillingTx) → L1 (M4c: the period lock of the cycle the
 * entry is posted into — the open cycle containing the business date, else the next open one) → L3 (the student's account lock) → the
 * Idempotency-Key lookup → the checks → L4 (a payment or refund row, where one is involved) → the row and its
 * ledger entry → the audit entry. The database triggers repeat the money rules (refund limit, reversal rules,
 * source keys) under the same locks. Balances are always read AFTER the account lock.
 */

/** A write's result: the body, and whether it is a replay of an earlier request with the same key. */
export interface IdempotentResult<T> {
  replayed: boolean;
  body: T;
}

const STUDENT_NOT_FOUND = () => AppError.notFound("Student not found");
const PAYMENT_NOT_FOUND = () => AppError.notFound("Payment not found");
const ENTRY_NOT_FOUND = () => AppError.notFound("Ledger entry not found");
const KEY_REUSED = () => new AppError(409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different request");

export const ledgerEntrySelect = {
  id: true,
  memberId: true,
  entryType: true,
  amountPaise: true,
  postedOn: true,
  sourceKey: true,
  reversesEntryId: true,
  paymentId: true,
  refundId: true,
  reason: true,
  requestHash: true,
  postedCycleId: true,
  serviceDate: true,
  mealTypeId: true,
  createdAt: true,
  creator: { select: { name: true } },
  reversedBy: { select: { id: true } },
} satisfies Prisma.LedgerEntrySelect;
type EntryRow = Prisma.LedgerEntryGetPayload<{ select: typeof ledgerEntrySelect }>;

const reversalOf = { select: { id: true, reversedBy: { select: { id: true } } } } as const;

const paymentSelect = {
  id: true,
  memberId: true,
  amountPaise: true,
  method: true,
  reference: true,
  receivedOn: true,
  possibleDuplicateOf: true,
  requestHash: true,
  createdAt: true,
  creator: { select: { name: true } },
  ledgerEntries: reversalOf,
  refunds: { select: { amountPaise: true, ledgerEntries: reversalOf } },
} satisfies Prisma.PaymentSelect;
type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>;

const refundSelect = {
  id: true,
  memberId: true,
  paymentId: true,
  amountPaise: true,
  method: true,
  reference: true,
  paidOn: true,
  reason: true,
  requestHash: true,
  createdAt: true,
  creator: { select: { name: true } },
  ledgerEntries: reversalOf,
} satisfies Prisma.RefundSelect;
type RefundRow = Prisma.RefundGetPayload<{ select: typeof refundSelect }>;

export function ledgerEntryView(e: EntryRow): LedgerEntryView {
  return {
    id: e.id,
    memberId: e.memberId,
    type: e.entryType,
    amountPaise: paiseToJson(e.amountPaise),
    postedOn: fromDbDate(e.postedOn),
    sourceKey: e.sourceKey,
    reversesEntryId: e.reversesEntryId,
    reversedByEntryId: e.reversedBy[0]?.id ?? null,
    paymentId: e.paymentId,
    refundId: e.refundId,
    reason: e.reason,
    recordedBy: e.creator?.name ?? null,
    postedCycleId: e.postedCycleId,
    serviceDate: e.serviceDate ? fromDbDate(e.serviceDate) : null,
    mealTypeId: e.mealTypeId,
    createdAt: e.createdAt.toISOString(),
  };
}

/** The posting entry of a payment or refund, and the reversal of it if any. */
function postingOf(entries: Array<{ id: string; reversedBy: Array<{ id: string }> }>): { entryId: string; reversalEntryId: string | null } {
  const entry = entries[0];
  if (!entry) throw new Error("payment or refund without its ledger entry (the database forbids this)");
  return { entryId: entry.id, reversalEntryId: entry.reversedBy[0]?.id ?? null };
}

function paymentView(p: PaymentRow): PaymentView {
  const posting = postingOf(p.ledgerEntries);
  const refunded = p.refunds.filter((r) => postingOf(r.ledgerEntries).reversalEntryId === null).reduce((sum, r) => sum + r.amountPaise, 0n);
  return {
    id: p.id,
    memberId: p.memberId,
    amountPaise: paiseToJson(p.amountPaise),
    method: p.method,
    reference: p.reference,
    receivedOn: fromDbDate(p.receivedOn),
    possibleDuplicateOf: p.possibleDuplicateOf,
    entryId: posting.entryId,
    reversed: posting.reversalEntryId !== null,
    reversalEntryId: posting.reversalEntryId,
    refundedPaise: paiseToJson(refunded),
    recordedBy: p.creator.name,
    createdAt: p.createdAt.toISOString(),
  };
}

function refundView(r: RefundRow): RefundView {
  const posting = postingOf(r.ledgerEntries);
  return {
    id: r.id,
    memberId: r.memberId,
    paymentId: r.paymentId,
    amountPaise: paiseToJson(r.amountPaise),
    method: r.method,
    reference: r.reference,
    paidOn: fromDbDate(r.paidOn),
    reason: r.reason,
    entryId: posting.entryId,
    reversed: posting.reversalEntryId !== null,
    reversalEntryId: posting.reversalEntryId,
    recordedBy: r.creator.name,
    createdAt: r.createdAt.toISOString(),
  };
}

function memberStatus(m: { deactivatedAt: Date | null; wrongNumberAt: Date | null }): AccountMemberStatus {
  return m.wrongNumberAt ? "WRONG_NUMBER" : m.deactivatedAt ? "INACTIVE" : "ACTIVE";
}

const bigMin = (a: bigint, b: bigint) => (a < b ? a : b);
const bigMax = (a: bigint, b: bigint) => (a > b ? a : b);

/** A student membership of this mess (any status: inactive students keep their account). Otherwise 404. */
async function requireStudent(db: Tx | PrismaClient, messId: string, memberId: string) {
  const member = await db.messMember.findFirst({
    where: { messId, id: memberId },
    select: { role: true, displayName: true, deactivatedAt: true, wrongNumberAt: true },
  });
  if (!member || member.role !== "STUDENT") throw STUDENT_NOT_FOUND();
  return member;
}

async function balanceOf(tx: Tx, messId: string, memberId: string): Promise<bigint> {
  const [row] = await tx.$queryRaw<{ balance: bigint }[]>`SELECT billing_account_balance(${messId}::uuid, ${memberId}::uuid) AS balance`;
  return row?.balance ?? 0n;
}

/** A payment's or refund's date: not after the mess's today, at most MAX_BACKDATE_DAYS before it. */
function checkPastDate(date: string, today: string, field: string, notBefore?: string): void {
  if (date > today) throw new AppError(409, "DATE_TOO_LATE", "That date is in the future", { field, latest: today });
  const backdate = addDays(today, -MAX_BACKDATE_DAYS);
  const earliest = notBefore !== undefined && notBefore > backdate ? notBefore : backdate;
  if (date < earliest) throw new AppError(409, "DATE_TOO_EARLY", "That date is too early", { field, earliest });
}

/**
 * Where an Idempotency-Key was already used in this mess (keys are unique per mess, across payments, refunds and
 * manual entries). Called under the account lock, so a retry of the same request finds the first one's rows.
 */
async function findKeyUse(tx: Tx, messId: string, key: string) {
  const payment = await tx.payment.findFirst({ where: { messId, idempotencyKey: key }, select: { id: true, requestHash: true } });
  if (payment) return { kind: "payment" as const, ...payment };
  const refund = await tx.refund.findFirst({ where: { messId, idempotencyKey: key }, select: { id: true, requestHash: true } });
  if (refund) return { kind: "refund" as const, ...refund };
  const entry = await tx.ledgerEntry.findFirst({ where: { messId, idempotencyKey: key }, select: { id: true, requestHash: true } });
  if (entry) return { kind: "entry" as const, id: entry.id, requestHash: entry.requestHash ?? "" };
  return null;
}

/**
 * Possible duplicates of a payment for one student (approved v2 §4): an unreversed payment with the same reference
 * (case-insensitive), or the same amount and method recorded within POSSIBLE_DUPLICATE_WINDOW_MINUTES. Newest first.
 */
async function possibleDuplicates(db: Tx | PrismaClient, messId: string, memberId: string, input: PaymentCheckRequest, limit: number): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM payments p
      JOIN ledger_entries e ON e.mess_id = p.mess_id AND e.payment_id = p.id
     WHERE p.mess_id = ${messId}::uuid AND p.member_id = ${memberId}::uuid
       AND NOT ledger_entry_reversed(e.mess_id, e.id)
       AND (
             (${input.reference}::text IS NOT NULL AND p.reference IS NOT NULL AND lower(p.reference) = lower(${input.reference}::text))
          OR (p.amount_paise = ${BigInt(input.amountPaise)} AND p.method = ${input.method}::payment_method
              AND p.created_at >= clock_timestamp() - make_interval(mins => ${POSSIBLE_DUPLICATE_WINDOW_MINUTES}::int))
           )
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

export function createLedgerService(prisma: PrismaClient, options: BillingOptions = {}) {
  const readEntry = async (db: Tx | PrismaClient, messId: string, id: string) =>
    ledgerEntryView(await db.ledgerEntry.findFirstOrThrow({ where: { messId, id }, select: ledgerEntrySelect }));
  const readPayment = async (db: Tx | PrismaClient, messId: string, id: string) =>
    paymentView(await db.payment.findFirstOrThrow({ where: { messId, id }, select: paymentSelect }));
  const readRefund = async (db: Tx | PrismaClient, messId: string, id: string) =>
    refundView(await db.refund.findFirstOrThrow({ where: { messId, id }, select: refundSelect }));

  async function paymentResponse(db: Tx | PrismaClient, messId: string, paymentId: string): Promise<RecordPaymentResponse> {
    const payment = await readPayment(db, messId, paymentId);
    return { payment, entry: await readEntry(db, messId, payment.entryId) };
  }
  async function refundResponse(db: Tx | PrismaClient, messId: string, refundId: string): Promise<RecordRefundResponse> {
    const refund = await readRefund(db, messId, refundId);
    return { refund, entry: await readEntry(db, messId, refund.entryId) };
  }

  return {
    /** Every student account of the mess with its balance (inactive students included: they keep their account). */
    async listAccounts(tenant: TenantContext, status: "all" | "due" | "credit" | "settled"): Promise<AccountListResponse> {
      const rows = await prisma.$queryRaw<
        { id: string; display_name: string | null; deactivated_at: Date | null; wrong_number_at: Date | null; balance: bigint }[]
      >`
        SELECT m.id, m.display_name, m.deactivated_at, m.wrong_number_at, COALESCE(sum(e.amount_paise), 0)::bigint AS balance
          FROM mess_members m
          LEFT JOIN ledger_entries e ON e.mess_id = m.mess_id AND e.member_id = m.id
         WHERE m.mess_id = ${tenant.messId}::uuid AND m.role = 'STUDENT'
         GROUP BY m.id
         ORDER BY lower(m.display_name), m.id`;
      const accounts: AccountSummary[] = rows
        .filter((r) => status === "all" || (status === "due" ? r.balance > 0n : status === "credit" ? r.balance < 0n : r.balance === 0n))
        .map((r) => ({
          memberId: r.id,
          studentName: r.display_name ?? "",
          memberStatus: memberStatus({ deactivatedAt: r.deactivated_at, wrongNumberAt: r.wrong_number_at }),
          balancePaise: paiseToJson(r.balance),
        }));
      const due = rows.filter((r) => accounts.some((a) => a.memberId === r.id)).reduce((s, r) => s + bigMax(r.balance, 0n), 0n);
      const credit = rows.filter((r) => accounts.some((a) => a.memberId === r.id)).reduce((s, r) => s + bigMax(-r.balance, 0n), 0n);
      return { accounts, totals: { duePaise: paiseToJson(due), creditPaise: paiseToJson(credit) } };
    },

    /** Payments and refunds posted on the mess's today and not reversed (read-only; for the Today dashboard). */
    async todayPayments(tenant: TenantContext): Promise<TodayPaymentsResponse> {
      const { businessDate, timeZone } = await readMessToday(prisma, tenant.messId, options);
      const rows = await prisma.$queryRaw<{ entry_type: "PAYMENT" | "REFUND"; n: number; total: string }[]>`
        SELECT e.entry_type::text AS entry_type, count(*)::int AS n, COALESCE(sum(e.amount_paise), 0)::text AS total
          FROM ledger_entries e
         WHERE e.mess_id = ${tenant.messId}::uuid AND e.posted_on = ${businessDate}::date AND e.entry_type IN ('PAYMENT', 'REFUND')
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.mess_id = e.mess_id AND r.reverses_entry_id = e.id)
         GROUP BY e.entry_type`;
      const of = (type: "PAYMENT" | "REFUND") => {
        const r = rows.find((x) => x.entry_type === type);
        // Payments are credits (negative) in the ledger; refunds are debits (positive). Shown as positive amounts.
        const total = r ? BigInt(r.total) : 0n;
        return { count: r?.n ?? 0, amountPaise: paiseToJson(total < 0n ? -total : total) };
      };
      return { businessDate, timeZone, payments: of("PAYMENT"), refunds: of("REFUND") };
    },

    /** The mess's most recent ledger entries, newest first (read-only; for the dashboard). */
    async recentEntries(tenant: TenantContext, limit: number): Promise<RecentLedgerResponse> {
      const rows = await prisma.ledgerEntry.findMany({
        where: { messId: tenant.messId },
        select: { ...ledgerEntrySelect, member: { select: { displayName: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
      });
      return { entries: rows.map((r) => ({ ...ledgerEntryView(r), studentName: r.member.displayName ?? "" })) };
    },

    /** One student's ledger (oldest first), payments with what is still refundable, and refunds. */
    async getAccount(tenant: TenantContext, memberId: string): Promise<AccountDetailResponse> {
      const member = await requireStudent(prisma, tenant.messId, memberId);
      const [entries, payments, refunds] = await Promise.all([
        prisma.ledgerEntry.findMany({ where: { messId: tenant.messId, memberId }, select: ledgerEntrySelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
        prisma.payment.findMany({ where: { messId: tenant.messId, memberId }, select: paymentSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
        prisma.refund.findMany({ where: { messId: tenant.messId, memberId }, select: refundSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
      ]);
      const balance = entries.reduce((sum, e) => sum + e.amountPaise, 0n);
      const credit = bigMax(-balance, 0n);
      return {
        account: { memberId, studentName: member.displayName ?? "", memberStatus: memberStatus(member), balancePaise: paiseToJson(balance) },
        duePaise: paiseToJson(bigMax(balance, 0n)),
        creditPaise: paiseToJson(credit),
        entries: entries.map(ledgerEntryView),
        payments: payments.map((p) => {
          const view = paymentView(p);
          const refundable = view.reversed ? 0n : bigMin(p.amountPaise - BigInt(view.refundedPaise), credit);
          return { ...view, refundablePaise: paiseToJson(bigMax(refundable, 0n)) };
        }),
        refunds: refunds.map(refundView),
      };
    },

    /** Possible duplicates before recording a payment. A warning only; recording is never refused for this. */
    async checkPayment(tenant: TenantContext, memberId: string, input: PaymentCheckRequest): Promise<PaymentCheckResponse> {
      await requireStudent(prisma, tenant.messId, memberId);
      const ids = await possibleDuplicates(prisma, tenant.messId, memberId, input, 5);
      return { matches: await Promise.all(ids.map((id) => readPayment(prisma, tenant.messId, id))) };
    },

    /**
     * Records a payment and its PAYMENT entry. Always records: a possible duplicate is linked
     * (`possibleDuplicateOf`) and audited, never refused. The same key and request returns the original.
     */
    async recordPayment(tenant: TenantContext, memberId: string, key: string, input: RecordPaymentRequest, actor: Actor, cycleMonth?: string): Promise<IdempotentResult<RecordPaymentResponse>> {
      const { messId } = tenant;
      const hash = requestHash("payment", { memberId, ...input });
      return withBillingTx(prisma, messId, options, async ({ tx, businessDate }) => {
        const postedCycleId = await lockPostingCycle(tx, messId, businessDate, cycleMonth); // L1 (M4c), before L3
        await lockAccount(tx, messId, memberId); // L3, then every read
        const used = await findKeyUse(tx, messId, key);
        if (used) {
          if (used.kind !== "payment" || used.requestHash !== hash) throw KEY_REUSED();
          return { replayed: true, body: await paymentResponse(tx, messId, used.id) };
        }
        const member = await requireStudent(tx, messId, memberId);
        if (member.wrongNumberAt) {
          throw new AppError(409, "MEMBER_WRONG_NUMBER", "This membership has a wrong phone number; record the payment on the corrected student");
        }
        checkPastDate(input.receivedOn, businessDate, "receivedOn");
        const [duplicateOf] = await possibleDuplicates(tx, messId, memberId, input, 1);

        const payment = await tx.payment.create({
          data: {
            messId,
            memberId,
            amountPaise: BigInt(input.amountPaise),
            method: input.method,
            reference: input.reference,
            receivedOn: toDbDate(input.receivedOn),
            possibleDuplicateOf: duplicateOf ?? null,
            idempotencyKey: key,
            requestHash: hash,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        const entry = await tx.ledgerEntry.create({
          data: {
            messId,
            memberId,
            entryType: "PAYMENT",
            amountPaise: -BigInt(input.amountPaise),
            postedOn: toDbDate(businessDate), // the trigger sets it from the database clock
            sourceKey: `payment:${payment.id}`,
            postedCycleId,
            paymentId: payment.id,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        const audit = { actorUserId: actor.userId, messId, targetType: "payment" as const, targetId: payment.id, ipAddress: actor.ipAddress };
        await recordAudit(tx, {
          ...audit,
          action: "payment.recorded",
          metadata: { memberId, entryId: entry.id, amountPaise: input.amountPaise, method: input.method, receivedOn: input.receivedOn },
        });
        if (duplicateOf) {
          await recordAudit(tx, { ...audit, action: "payment.flagged_possible_duplicate", metadata: { memberId, possibleDuplicateOf: duplicateOf } });
        }
        return { replayed: false, body: await paymentResponse(tx, messId, payment.id) };
      });
    },

    /**
     * Pays money back against a received payment: at most min(the payment's unrefunded part, the account's credit),
     * read under the account lock with the payment row locked (the trigger checks the same).
     */
    async recordRefund(tenant: TenantContext, memberId: string, key: string, input: RecordRefundRequest, actor: Actor): Promise<IdempotentResult<RecordRefundResponse>> {
      const { messId } = tenant;
      const hash = requestHash("refund", { memberId, ...input });
      return withBillingTx(prisma, messId, options, async ({ tx, businessDate }) => {
        const postedCycleId = await lockPostingCycle(tx, messId, businessDate); // L1 (M4c), before L3
        await lockAccount(tx, messId, memberId); // L3
        const used = await findKeyUse(tx, messId, key);
        if (used) {
          if (used.kind !== "refund" || used.requestHash !== hash) throw KEY_REUSED();
          return { replayed: true, body: await refundResponse(tx, messId, used.id) };
        }
        await requireStudent(tx, messId, memberId);
        const payment = await tx.payment.findFirst({
          where: { messId, id: input.paymentId, memberId },
          select: { amountPaise: true, receivedOn: true },
        });
        if (!payment) throw PAYMENT_NOT_FOUND();
        await tx.$queryRaw`SELECT 1 FROM payments WHERE mess_id = ${messId}::uuid AND id = ${input.paymentId}::uuid FOR UPDATE`; // L4
        checkPastDate(input.paidOn, businessDate, "paidOn", fromDbDate(payment.receivedOn));

        const [state] = await tx.$queryRaw<{ reversed: boolean; refunded: bigint }[]>`
          SELECT ledger_entry_reversed(e.mess_id, e.id) AS reversed, payment_refunded_paise(e.mess_id, e.payment_id) AS refunded
            FROM ledger_entries e WHERE e.mess_id = ${messId}::uuid AND e.payment_id = ${input.paymentId}::uuid`;
        if (!state) throw new Error("payment without its ledger entry (the database forbids this)");
        if (state.reversed) throw new AppError(409, "REFUND_PAYMENT_REVERSED", "This payment was reversed and cannot be refunded");
        const remaining = payment.amountPaise - state.refunded;
        const credit = bigMax(-(await balanceOf(tx, messId, memberId)), 0n);
        const refundable = bigMax(bigMin(remaining, credit), 0n);
        if (BigInt(input.amountPaise) > refundable) {
          throw new AppError(409, "REFUND_EXCEEDS_REFUNDABLE", "That is more than can be refunded against this payment", {
            refundablePaise: paiseToJson(refundable),
            paymentRemainingPaise: paiseToJson(remaining),
            creditPaise: paiseToJson(credit),
          });
        }

        const refund = await tx.refund.create({
          data: {
            messId,
            memberId,
            paymentId: input.paymentId,
            amountPaise: BigInt(input.amountPaise),
            method: input.method,
            reference: input.reference,
            paidOn: toDbDate(input.paidOn),
            reason: input.reason,
            idempotencyKey: key,
            requestHash: hash,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        const entry = await tx.ledgerEntry.create({
          data: {
            messId,
            memberId,
            entryType: "REFUND",
            amountPaise: BigInt(input.amountPaise),
            postedOn: toDbDate(businessDate),
            sourceKey: `refund:${refund.id}`,
            postedCycleId,
            refundId: refund.id,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: "refund.recorded",
          actorUserId: actor.userId,
          messId,
          targetType: "refund",
          targetId: refund.id,
          metadata: { memberId, paymentId: input.paymentId, entryId: entry.id, amountPaise: input.amountPaise, method: input.method, paidOn: input.paidOn },
          ipAddress: actor.ipAddress,
        });
        return { replayed: false, body: await refundResponse(tx, messId, refund.id) };
      });
    },

    /** A manual correction (either sign) with a mandatory reason. The reason stays on the entry, not in the audit log. */
    async recordAdjustment(tenant: TenantContext, memberId: string, key: string, input: LedgerAdjustmentRequest, actor: Actor, cycleMonth?: string): Promise<IdempotentResult<LedgerEntryResponse>> {
      const { messId } = tenant;
      const hash = requestHash("adjustment", { memberId, ...input });
      return withBillingTx(prisma, messId, options, async ({ tx, businessDate }) => {
        const postedCycleId = await lockPostingCycle(tx, messId, businessDate, cycleMonth); // L1 (M4c), before L3
        await lockAccount(tx, messId, memberId); // L3
        const used = await findKeyUse(tx, messId, key);
        if (used) {
          if (used.kind !== "entry" || used.requestHash !== hash) throw KEY_REUSED();
          return { replayed: true, body: { entry: await readEntry(tx, messId, used.id) } };
        }
        await requireStudent(tx, messId, memberId);
        const id = uuidv7();
        await tx.ledgerEntry.create({
          data: {
            id,
            messId,
            memberId,
            entryType: "ADJUSTMENT",
            amountPaise: BigInt(input.amountPaise),
            postedOn: toDbDate(businessDate),
            sourceKey: `adjustment:${id}`,
            postedCycleId,
            reason: input.reason,
            idempotencyKey: key,
            requestHash: hash,
            createdBy: actor.userId,
          },
        });
        await recordAudit(tx, {
          action: "ledger.adjusted",
          actorUserId: actor.userId,
          messId,
          targetType: "ledger_entry",
          targetId: id,
          metadata: { memberId, amountPaise: input.amountPaise },
          ipAddress: actor.ipAddress,
        });
        return { replayed: false, body: { entry: await readEntry(tx, messId, id) } };
      });
    },

    /**
     * Reverses a PAYMENT, REFUND or ADJUSTMENT entry exactly, once, with a reason. A payment with active refunds
     * cannot be reversed (REFUNDS_EXIST): reverse the refunds first. Derived entries are corrected by settlement.
     */
    async reverseEntry(tenant: TenantContext, entryId: string, key: string, input: ReverseEntryRequest, actor: Actor): Promise<IdempotentResult<LedgerEntryResponse>> {
      const { messId } = tenant;
      const hash = requestHash("reversal", { entryId, ...input });
      return withBillingTx(prisma, messId, options, async ({ tx, businessDate }) => {
        // The student is found WITHOUT a lock (an entry never changes), then their account is locked and all is re-read.
        const found = await tx.ledgerEntry.findFirst({ where: { messId, id: entryId }, select: { memberId: true } });
        if (!found) throw ENTRY_NOT_FOUND();
        const postedCycleId = await lockPostingCycle(tx, messId, businessDate); // L1 (M4c), before L3
        await lockAccount(tx, messId, found.memberId); // L3
        const used = await findKeyUse(tx, messId, key);
        if (used) {
          if (used.kind !== "entry" || used.requestHash !== hash) throw KEY_REUSED();
          return { replayed: true, body: { entry: await readEntry(tx, messId, used.id) } };
        }
        const entry = await tx.ledgerEntry.findFirstOrThrow({ where: { messId, id: entryId }, select: ledgerEntrySelect });
        if (!(MANUALLY_REVERSIBLE_TYPES as readonly string[]).includes(entry.entryType)) {
          throw new AppError(409, "NOT_REVERSIBLE", "Only payment, refund and adjustment entries can be reversed by hand");
        }
        if (entry.reversedBy[0]) {
          throw new AppError(409, "ALREADY_REVERSED", "This entry has already been reversed", { reversalEntryId: entry.reversedBy[0].id });
        }
        if (entry.entryType === "PAYMENT" && entry.paymentId) {
          await tx.$queryRaw`SELECT 1 FROM payments WHERE mess_id = ${messId}::uuid AND id = ${entry.paymentId}::uuid FOR UPDATE`; // L4
          const [state] = await tx.$queryRaw<{ refunded: bigint }[]>`SELECT payment_refunded_paise(${messId}::uuid, ${entry.paymentId}::uuid) AS refunded`;
          if ((state?.refunded ?? 0n) > 0n) throw new AppError(409, "REFUNDS_EXIST", "Reverse this payment's refunds first");
        } else if (entry.entryType === "REFUND" && entry.refundId) {
          await tx.$queryRaw`SELECT 1 FROM refunds WHERE mess_id = ${messId}::uuid AND id = ${entry.refundId}::uuid FOR UPDATE`; // L4
        }

        const reversal = await tx.ledgerEntry.create({
          data: {
            messId,
            memberId: entry.memberId,
            entryType: "REVERSAL",
            amountPaise: -entry.amountPaise,
            postedOn: entry.postedOn, // the trigger sets it from the database clock
            sourceKey: `reversal:${entry.id}`,
            postedCycleId,
            reversesEntryId: entry.id,
            reason: input.reason,
            idempotencyKey: key,
            requestHash: hash,
            createdBy: actor.userId,
          },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: "ledger.reversed",
          actorUserId: actor.userId,
          messId,
          targetType: "ledger_entry",
          targetId: reversal.id,
          metadata: { memberId: entry.memberId, reversesEntryId: entry.id, reversedType: entry.entryType, amountPaise: paiseToJson(-entry.amountPaise) },
          ipAddress: actor.ipAddress,
        });
        return { replayed: false, body: { entry: await readEntry(tx, messId, reversal.id) } };
      });
    },
  };
}

export type LedgerService = ReturnType<typeof createLedgerService>;
