/**
 * Online payment of a student's dues (Razorpay Test Mode), on top of the existing billing system:
 *
 *  createOrder  MESSWALA (payments:record), for a student of their mess. The amount is the student's ledger balance.
 *               Returns a pay token for the student, who has no login; only its hash is stored.
 *  checkout     PUBLIC, by pay token: what Razorpay Checkout needs for that one order.
 *  verify       PUBLIC, by pay token: checks Checkout's signature. Writes NOTHING: a browser can never mark a bill paid.
 *  handleEvent  Signed webhooks only. A captured payment is recorded with the ordinary LedgerService.recordPayment,
 *               with the Razorpay payment id as its Idempotency-Key, so redeliveries and races post it once.
 *
 * razorpay_payments tracks each attempt:  PENDING → FAILED | CAPTURED → RECORDED.  A captured payment that cannot be
 * posted yet (e.g. no open billing month) stays CAPTURED with a problem code and can be retried. One that must not be
 * posted by itself (wrong amount, a second payment for a paid order) becomes NEEDS_REVIEW.
 */
import { createHash, randomBytes } from "node:crypto";
import type {
  CreateRazorpayOrderResponse,
  PaymentMethod,
  RazorpayCheckoutResponse,
  RazorpayUnrecordedResponse,
  RazorpayVerifyResponse,
} from "@aaharvatika/shared";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { readMessToday } from "../billing/billing-tx.js";
import type { LedgerService } from "../billing/ledger.service.js";
import { paiseToJson } from "../billing/money.js";
import type { Actor } from "../mess/mess.service.js";
import type { RazorpayClient } from "./razorpay.client.js";

const PAY_TOKEN_TTL_MS = 24 * 3_600_000;
/** Razorpay's smallest order: ₹1. */
const MIN_ORDER_PAISE = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const LINK_INVALID = () => AppError.notFound("This payment link is not valid any more. Ask the mess for a new one");
const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";
const methodOf = (method: string): PaymentMethod => (method === "upi" ? "UPI" : method === "netbanking" ? "BANK_TRANSFER" : "OTHER");

export const eventSchema = z.object({
  event: z.string(),
  payload: z.object({
    payment: z.object({
      entity: z.object({
        id: z.string().regex(/^pay_[A-Za-z0-9]{1,60}$/),
        order_id: z.string().max(64).nullish(),
        amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        currency: z.string().max(8),
        status: z.string(),
        method: z.string().max(32).nullish(),
        created_at: z.number().int().positive().max(8_640_000_000_000),
      }),
    }),
  }),
});
export const EVENTS: Record<string, "PENDING" | "FAILED" | "CAPTURED"> = {
  "payment.authorized": "PENDING",
  "payment.failed": "FAILED",
  "payment.captured": "CAPTURED",
  "order.paid": "CAPTURED",
};

export type WebhookOutcome = "IGNORED" | "PENDING" | "FAILED" | "RECORDED" | "CAPTURED" | "NEEDS_REVIEW";

export function createRazorpayService(
  prisma: PrismaClient,
  deps: { client: RazorpayClient; ledger: Pick<LedgerService, "getAccount" | "recordPayment">; messIds: readonly string[]; clock?: () => Date },
) {
  const now = () => deps.clock?.() ?? new Date();
  const enabledFor = (messId: string) => deps.messIds.includes(messId);
  function assertEnabled(messId: string): void {
    if (!enabledFor(messId)) throw new AppError(403, "ONLINE_PAYMENTS_NOT_ENABLED", "Online payments are not switched on for this mess");
  }

  async function orderForToken(token: string) {
    const order = await prisma.razorpayOrder.findUnique({
      where: { tokenHash: hashToken(token) },
      select: {
        id: true, messId: true, memberId: true, providerOrderId: true, amountPaise: true, expiresAt: true,
        mess: { select: { name: true, status: true } },
        payments: { where: { status: "RECORDED" }, select: { id: true } },
      },
    });
    if (!order || !enabledFor(order.messId) || order.mess.status === "SUSPENDED") throw LINK_INVALID();
    return order;
  }

  /** Posts a CAPTURED attempt to the ledger. Safe to repeat: the ledger replays the same key. */
  async function record(id: string): Promise<WebhookOutcome> {
    const row = await prisma.razorpayPayment.findUniqueOrThrow({
      where: { id },
      select: {
        status: true, messId: true, providerPaymentId: true, amountPaise: true, method: true, paidAt: true,
        order: { select: { memberId: true, createdBy: true } },
        mess: { select: { timeZone: true } },
      },
    });
    if (row.status !== "CAPTURED") return row.status;
    const tenant: TenantContext = { messId: row.messId, membershipId: "razorpay", role: "MESSWALA", permissions: [] };
    try {
      const result = await deps.ledger.recordPayment(
        tenant,
        row.order.memberId,
        `razorpay:${row.providerPaymentId}`,
        {
          amountPaise: paiseToJson(row.amountPaise),
          method: methodOf(row.method),
          // "test" stays visible in the ledger: this is not real money.
          reference: `razorpay-test:${row.providerPaymentId}`,
          receivedOn: new Intl.DateTimeFormat("en-CA", { timeZone: row.mess.timeZone }).format(row.paidAt),
        },
        // A webhook has no session: the entry is attributed to the messwala who created the payment link.
        { userId: row.order.createdBy, ipAddress: undefined },
      );
      await prisma.razorpayPayment.update({ where: { id }, data: { status: "RECORDED", paymentId: result.body.payment.id, problem: null } });
      return "RECORDED";
    } catch (err) {
      // A refusal (4xx) will not change by itself: keep it for the messwala. Anything else is retried by Razorpay.
      if (err instanceof AppError && err.statusCode < 500) {
        await prisma.razorpayPayment.updateMany({ where: { id, status: "CAPTURED" }, data: { problem: err.code.slice(0, 64) } });
        return "CAPTURED";
      }
      throw err;
    }
  }

  return {
    async createOrder(tenant: TenantContext, memberId: string, actor: Actor): Promise<CreateRazorpayOrderResponse> {
      assertEnabled(tenant.messId);
      if (!UUID.test(memberId)) throw AppError.notFound("Student not found");
      const { account, duePaise } = await deps.ledger.getAccount(tenant, memberId); // 404 unless a student of THIS mess
      if (account.memberStatus === "WRONG_NUMBER") throw new AppError(409, "MEMBER_WRONG_NUMBER", "This membership has a wrong phone number");
      if (duePaise < MIN_ORDER_PAISE) throw new AppError(409, "NOTHING_DUE", "This student has nothing to pay online");
      // Do not collect money that could not be posted.
      const { businessDate } = await readMessToday(prisma, tenant.messId, {});
      const [cycle] = await prisma.$queryRaw<{ id: string | null }[]>`SELECT billing_posting_cycle(${tenant.messId}::uuid, ${businessDate}::date)::text AS id`;
      if (!cycle?.id) throw new AppError(409, "NO_OPEN_CYCLE", "There is no open billing month for this date. Open the month first");

      const { id: providerOrderId } = await deps.client.createOrder({ amountPaise: duePaise, receipt: memberId });
      const payToken = randomBytes(32).toString("base64url");
      const at = now();
      const expiresAt = new Date(at.getTime() + PAY_TOKEN_TTL_MS);
      await prisma.$transaction([
        // One live link per student: earlier ones stop working.
        prisma.razorpayOrder.updateMany({ where: { messId: tenant.messId, memberId, expiresAt: { gt: at } }, data: { expiresAt: at } }),
        prisma.razorpayOrder.create({
          data: { messId: tenant.messId, memberId, providerOrderId, amountPaise: BigInt(duePaise), tokenHash: hashToken(payToken), expiresAt, createdBy: actor.userId },
        }),
      ]);
      return { orderId: providerOrderId, amountPaise: duePaise, currency: "INR", payToken, expiresAt: expiresAt.toISOString() };
    },

    async checkout(token: string): Promise<RazorpayCheckoutResponse> {
      const order = await orderForToken(token);
      if (order.payments.length > 0) throw new AppError(409, "ORDER_ALREADY_PAID", "This bill has already been paid");
      if (order.expiresAt <= now()) throw LINK_INVALID();
      const { duePaise } = await deps.ledger.getAccount({ messId: order.messId, membershipId: "razorpay", role: "MESSWALA", permissions: [] }, order.memberId);
      if (BigInt(duePaise) !== order.amountPaise) throw new AppError(409, "AMOUNT_CHANGED", "The amount due has changed. Ask the mess for a new payment link");
      return { keyId: deps.client.keyId, orderId: order.providerOrderId, amountPaise: duePaise, currency: "INR", messName: order.mess.name };
    },

    /** Read-only on purpose. An expired link still verifies: the student may have paid just before it expired. */
    async verify(input: { token: string; razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }): Promise<RazorpayVerifyResponse> {
      const order = await orderForToken(input.token);
      // The order id is OURS, from the database; the one in the request only has to agree with it.
      if (input.razorpay_order_id !== order.providerOrderId || !deps.client.verifyPaymentSignature(order.providerOrderId, input.razorpay_payment_id, input.razorpay_signature)) {
        throw new AppError(400, "INVALID_PAYMENT_SIGNATURE", "This payment could not be verified");
      }
      return { status: order.payments.length > 0 ? "PAID" : "PROCESSING" };
    },

    /** One webhook event whose signature has ALREADY been verified. Idempotent; events may repeat or arrive out of order. */
    async handleEvent(payload: unknown): Promise<WebhookOutcome> {
      const parsed = eventSchema.safeParse(payload);
      if (!parsed.success) return "IGNORED";
      const target = EVENTS[parsed.data.event];
      const p = parsed.data.payload.payment.entity;
      if (!target || !p.order_id || (target === "CAPTURED" && p.status !== "captured")) return "IGNORED";
      const order = await prisma.razorpayOrder.findUnique({ where: { providerOrderId: p.order_id }, select: { id: true, messId: true, amountPaise: true } });
      if (!order || !enabledFor(order.messId)) return "IGNORED";

      const mismatch = p.currency !== "INR" || BigInt(p.amount) !== order.amountPaise;
      await prisma.razorpayPayment.createMany({
        data: [{ messId: order.messId, orderId: order.id, providerPaymentId: p.id, status: "PENDING", amountPaise: BigInt(p.amount), currency: p.currency, method: p.method ?? "unknown", paidAt: new Date(p.created_at * 1000) }],
        skipDuplicates: true,
      });
      const row = await prisma.razorpayPayment.findUniqueOrThrow({ where: { providerPaymentId: p.id }, select: { id: true, orderId: true, status: true } });
      if (row.orderId !== order.id) return "IGNORED";

      // Each move is conditional on the current status, so a late or repeated event never moves an attempt backwards.
      if (target === "PENDING") return row.status;
      if (target === "FAILED") {
        const { count } = await prisma.razorpayPayment.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "FAILED" } });
        return count > 0 ? "FAILED" : row.status;
      }
      const review = (problem: string) => prisma.razorpayPayment.updateMany({ where: { id: row.id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "NEEDS_REVIEW", problem } });
      if (mismatch) {
        await review("AMOUNT_MISMATCH");
        return "NEEDS_REVIEW";
      }
      try {
        await prisma.razorpayPayment.updateMany({ where: { id: row.id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CAPTURED" } });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await review("ORDER_ALREADY_PAID");
        return "NEEDS_REVIEW";
      }
      return record(row.id);
    },

    /** Money Razorpay has captured that is not in the ledger. */
    async unrecorded(tenant: TenantContext): Promise<RazorpayUnrecordedResponse> {
      assertEnabled(tenant.messId);
      const rows = await prisma.razorpayPayment.findMany({
        where: { messId: tenant.messId, status: { in: ["CAPTURED", "NEEDS_REVIEW"] } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
        include: { order: { select: { memberId: true, member: { select: { displayName: true } } } } },
      });
      return {
        items: rows.map((r) => ({
          id: r.id, memberId: r.order.memberId, studentName: r.order.member.displayName ?? "", providerPaymentId: r.providerPaymentId,
          status: r.status as "CAPTURED" | "NEEDS_REVIEW", amountPaise: paiseToJson(r.amountPaise), currency: r.currency, problem: r.problem, paidAt: r.paidAt.toISOString(),
        })),
      };
    },

    /** Messwala: try again to post a CAPTURED payment, e.g. after opening the billing month. */
    async retry(tenant: TenantContext, id: string): Promise<{ status: WebhookOutcome }> {
      assertEnabled(tenant.messId);
      const row = UUID.test(id) ? await prisma.razorpayPayment.findFirst({ where: { id, messId: tenant.messId }, select: { status: true } }) : null;
      if (!row) throw AppError.notFound("Payment not found");
      if (row.status !== "CAPTURED" && row.status !== "RECORDED") throw new AppError(409, "PAYMENT_NOT_RETRYABLE", "Only a captured payment can be recorded");
      return { status: await record(id) };
    },
  };
}

export type RazorpayService = ReturnType<typeof createRazorpayService>;
