/**
 * What a messwala pays AaharVatika: ₹50 per billable student per month, as one invoice per mess and month.
 *
 * Billable student (the definition, in one place): a STUDENT membership of the mess that is not a wrong-number
 * membership and was active for at least one moment of the billed month, in the mess's own time zone (joined before
 * the month ended, and not deactivated at or before its first instant). Counted once per membership, whether or not
 * the student has a plan, has eaten, or has paid. An active meal plan is NOT required.
 *
 *  generate     OPERATOR (script), after a month has ended. One invoice per mess and month: the unique key makes a
 *               repeat run a no-op. The students counted are stored on the invoice.
 *  summary etc. MESSWALA of that mess (platform_billing:manage): their own invoices and payments, nothing else.
 *  createOrder  An invoice's exact amount, from the database. The client never sends an amount.
 *  verify       Checks Checkout's signature. Writes NOTHING: only a signed webhook can pay an invoice.
 *  handleEvent  Signed webhooks. platform_payments tracks each attempt: PENDING → FAILED | SUCCEEDED | NEEDS_REVIEW.
 *               At most one attempt per invoice can succeed (partial unique index); money that arrives for an
 *               invoice that is already paid, void, or for a different amount is held for a person, never applied.
 *
 * This is a separate set of tables from students' payments and ledger: neither can post into the other.
 */
import type {
  PayPlatformInvoiceResponse,
  PlatformBillingResponse,
  PlatformInvoiceDetail,
  PlatformInvoiceSummary,
  PlatformVerifyResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { paiseToJson } from "../billing/money.js";
import type { Actor } from "../mess/mess.service.js";
import { EVENTS, eventSchema } from "../razorpay/razorpay.service.js";
import type { RazorpayClient } from "../razorpay/razorpay.client.js";
import { PLATFORM_FEE_PER_STUDENT_PAISE, PLATFORM_INVOICE_DUE_DAYS } from "./platform-billing.config.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";
const day = (d: Date) => d.toISOString().slice(0, 10);
const NOT_FOUND = () => AppError.notFound("Invoice not found");

export type WebhookOutcome = "NOT_PLATFORM" | "IGNORED" | "PENDING" | "FAILED" | "PAID" | "NEEDS_REVIEW";

/** First and last day of a "YYYY-MM" month. */
export function monthBounds(month: string): { start: string; end: string } {
  const m = MONTH.exec(month);
  if (!m) throw new RangeError("month must look like 2026-12");
  const year = Number(m[1]);
  const mon = Number(m[2]);
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, "0")}` };
}
const addDays = (date: string, days: number) => day(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000));
const dateIn = (timeZone: string, at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);

export interface IssueResult {
  messId: string;
  outcome: "ISSUED" | "EXISTS" | "NO_STUDENTS" | "MONTH_NOT_OVER";
  billableStudents: number;
  amountPaise: number;
}

export function createPlatformBillingService(
  prisma: PrismaClient,
  deps: { client?: RazorpayClient | undefined; clock?: () => Date; ratePaise?: bigint } = {},
) {
  const now = () => deps.clock?.() ?? new Date();
  const rate = deps.ratePaise ?? PLATFORM_FEE_PER_STUDENT_PAISE;

  /** The memberships billable for a month (ids, sorted). */
  async function billableMembers(messId: string, periodStart: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT mm.id::text AS id
        FROM mess_members mm JOIN messes m ON m.id = mm.mess_id
       WHERE mm.mess_id = ${messId}::uuid AND mm.role = 'STUDENT' AND mm.wrong_number_at IS NULL
         AND mm.created_at < ((${periodStart}::date + INTERVAL '1 month')::timestamp AT TIME ZONE m.time_zone)
         AND (mm.deactivated_at IS NULL OR mm.deactivated_at > (${periodStart}::date::timestamp AT TIME ZONE m.time_zone))
       ORDER BY mm.id`;
    return rows.map((r) => r.id);
  }

  const toSummary = (
    i: { id: string; periodStart: Date; periodEnd: Date; billableStudents: number; ratePaise: bigint; amountPaise: bigint; status: "DUE" | "PAID" | "VOID"; dueOn: Date; issuedAt: Date; paidAt: Date | null },
    today: string,
  ): PlatformInvoiceSummary => ({
    id: i.id, periodStart: day(i.periodStart), periodEnd: day(i.periodEnd), billableStudents: i.billableStudents,
    ratePaise: paiseToJson(i.ratePaise), amountPaise: paiseToJson(i.amountPaise), status: i.status, dueOn: day(i.dueOn),
    issuedAt: i.issuedAt.toISOString(), paidAt: i.paidAt?.toISOString() ?? null, overdue: i.status === "DUE" && day(i.dueOn) < today,
  });

  async function messClock(messId: string): Promise<{ today: string; timeZone: string; status: string }> {
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true, status: true } });
    return { today: dateIn(mess.timeZone, now()), timeZone: mess.timeZone, status: mess.status };
  }

  const invoiceOf = async (messId: string, id: string) => {
    const row = UUID.test(id) ? await prisma.platformInvoice.findFirst({ where: { id, messId } }) : null;
    if (!row) throw NOT_FOUND();
    return row;
  };

  return {
    billableMembers,
    monthBounds,

    /**
     * OPERATOR: issue the invoice for one finished month to every ACTIVE mess that had billable students. Safe to run
     * again and concurrently: the (mess, month) key allows one invoice, and an existing one is never touched.
     */
    async generate(month: string): Promise<IssueResult[]> {
      const { start, end } = monthBounds(month);
      const messes = await prisma.mess.findMany({ where: { status: "ACTIVE" }, select: { id: true, timeZone: true }, orderBy: { id: "asc" } });
      const results: IssueResult[] = [];
      for (const mess of messes) {
        if (dateIn(mess.timeZone, now()) <= end) {
          results.push({ messId: mess.id, outcome: "MONTH_NOT_OVER", billableStudents: 0, amountPaise: 0 });
          continue;
        }
        const ids = await billableMembers(mess.id, start);
        if (ids.length === 0) {
          results.push({ messId: mess.id, outcome: "NO_STUDENTS", billableStudents: 0, amountPaise: 0 });
          continue;
        }
        const amount = rate * BigInt(ids.length);
        const issued = await prisma.$transaction(async (tx) => {
          const { count } = await tx.platformInvoice.createMany({
            data: [{ messId: mess.id, periodStart: new Date(`${start}T00:00:00Z`), periodEnd: new Date(`${end}T00:00:00Z`), billableStudents: ids.length, billableMemberIds: ids, ratePaise: rate, amountPaise: amount, dueOn: new Date(`${addDays(end, PLATFORM_INVOICE_DUE_DAYS)}T00:00:00Z`) }],
            skipDuplicates: true,
          });
          if (count === 0) return false;
          const invoice = await tx.platformInvoice.findUniqueOrThrow({ where: { messId_periodStart: { messId: mess.id, periodStart: new Date(`${start}T00:00:00Z`) } }, select: { id: true } });
          await recordAudit(tx, { action: "platform_invoice.issued", messId: mess.id, targetType: "platform_invoice", targetId: invoice.id, metadata: { month, billableStudents: ids.length, amountPaise: paiseToJson(amount) } });
          return true;
        });
        results.push({ messId: mess.id, outcome: issued ? "ISSUED" : "EXISTS", billableStudents: ids.length, amountPaise: paiseToJson(amount) });
      }
      return results;
    },

    /** MESSWALA: the mess's own platform billing: status, the month in progress, and its invoices. */
    async summary(tenant: TenantContext): Promise<PlatformBillingResponse> {
      const { today } = await messClock(tenant.messId);
      const month = today.slice(0, 7);
      const { start, end } = monthBounds(month);
      const [rows, live] = await Promise.all([
        prisma.platformInvoice.findMany({ where: { messId: tenant.messId }, orderBy: { periodStart: "desc" }, take: 36 }),
        billableMembers(tenant.messId, start),
      ]);
      const invoices = rows.map((r) => toSummary(r, today));
      const open = invoices.filter((i) => i.status === "DUE");
      return {
        ratePaise: paiseToJson(rate),
        onlinePaymentsEnabled: Boolean(deps.client),
        subscriptionStatus: open.some((i) => i.overdue) ? "OVERDUE" : open.length > 0 ? "PAYMENT_DUE" : "CURRENT",
        outstandingPaise: open.reduce((sum, i) => sum + i.amountPaise, 0),
        currentMonth: { periodStart: start, periodEnd: end, billableStudents: live.length, estimatedAmountPaise: paiseToJson(rate * BigInt(live.length)) },
        invoices,
      };
    },

    async invoice(tenant: TenantContext, id: string): Promise<PlatformInvoiceDetail> {
      const inv = await invoiceOf(tenant.messId, id);
      const { today } = await messClock(tenant.messId);
      const payments = await prisma.platformPayment.findMany({ where: { messId: tenant.messId, invoiceId: inv.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      return {
        ...toSummary(inv, today),
        payments: payments.map((p) => ({ id: p.id, status: p.status, amountPaise: paiseToJson(p.amountPaise), method: p.method, paidAt: p.paidAt.toISOString(), providerPaymentId: p.providerPaymentId, problem: p.problem })),
      };
    },

    /** MESSWALA: start paying one invoice. The amount is the invoice's; an order is reused rather than duplicated. */
    async createOrder(tenant: TenantContext, id: string, actor: Actor): Promise<PayPlatformInvoiceResponse> {
      if (!deps.client) throw new AppError(403, "ONLINE_PAYMENTS_NOT_ENABLED", "Online payment of AaharVatika invoices is not switched on yet");
      const inv = await invoiceOf(tenant.messId, id);
      if (inv.status !== "DUE") throw new AppError(409, "INVOICE_NOT_PAYABLE", inv.status === "PAID" ? "This invoice has already been paid" : "This invoice is void");
      const held = await prisma.platformPayment.count({ where: { invoiceId: inv.id, status: "NEEDS_REVIEW" } });
      if (held > 0) throw new AppError(409, "PAYMENT_UNDER_REVIEW", "A payment for this invoice needs to be checked by AaharVatika first");
      const existing = await prisma.platformOrder.findFirst({ where: { messId: tenant.messId, invoiceId: inv.id, amountPaise: inv.amountPaise }, orderBy: { createdAt: "desc" }, select: { providerOrderId: true } });
      let orderId = existing?.providerOrderId;
      if (!orderId) {
        orderId = (await deps.client.createOrder({ amountPaise: paiseToJson(inv.amountPaise), receipt: inv.id })).id;
        await prisma.platformOrder.create({ data: { messId: tenant.messId, invoiceId: inv.id, providerOrderId: orderId, amountPaise: inv.amountPaise, createdBy: actor.userId } });
      }
      return { keyId: deps.client.keyId, orderId, invoiceId: inv.id, amountPaise: paiseToJson(inv.amountPaise), currency: "INR" };
    },

    /** Read-only on purpose: a browser can never mark an invoice paid. */
    async verify(tenant: TenantContext, input: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }): Promise<PlatformVerifyResponse> {
      if (!deps.client) throw new AppError(403, "ONLINE_PAYMENTS_NOT_ENABLED", "Online payment of AaharVatika invoices is not switched on yet");
      // The order must be one of THIS mess's; the id in the request only has to agree with ours.
      const order = await prisma.platformOrder.findFirst({ where: { providerOrderId: input.razorpay_order_id, messId: tenant.messId }, select: { providerOrderId: true, invoice: { select: { status: true } } } });
      if (!order || !deps.client.verifyPaymentSignature(order.providerOrderId, input.razorpay_payment_id, input.razorpay_signature)) {
        throw new AppError(400, "INVALID_PAYMENT_SIGNATURE", "This payment could not be verified");
      }
      return { status: order.invoice.status === "PAID" ? "PAID" : "PROCESSING" };
    },

    /** One webhook event whose signature has ALREADY been verified. Idempotent; events may repeat or arrive out of order. */
    async handleEvent(payload: unknown): Promise<WebhookOutcome> {
      const parsed = eventSchema.safeParse(payload);
      if (!parsed.success) return "NOT_PLATFORM";
      const target = EVENTS[parsed.data.event];
      const p = parsed.data.payload.payment.entity;
      if (!p.order_id) return "NOT_PLATFORM";
      // Ownership comes from OUR order, never from the payload.
      const order = await prisma.platformOrder.findUnique({ where: { providerOrderId: p.order_id }, select: { id: true, messId: true, invoiceId: true, amountPaise: true } });
      if (!order) return "NOT_PLATFORM";
      if (!target || (target === "CAPTURED" && p.status !== "captured")) return "IGNORED";

      await prisma.platformPayment.createMany({
        data: [{ messId: order.messId, invoiceId: order.invoiceId, orderId: order.id, providerPaymentId: p.id, status: "PENDING", amountPaise: BigInt(p.amount), currency: p.currency, method: p.method ?? "unknown", paidAt: new Date(p.created_at * 1000) }],
        skipDuplicates: true,
      });
      const row = await prisma.platformPayment.findUniqueOrThrow({ where: { providerPaymentId: p.id }, select: { id: true, orderId: true, status: true } });
      if (row.orderId !== order.id) return "IGNORED";
      const done = (s: string): WebhookOutcome => (s === "SUCCEEDED" ? "PAID" : (s as WebhookOutcome));

      // Each move is conditional on the current status, so a late or repeated event never moves an attempt backwards.
      if (target === "PENDING") return done(row.status);
      if (target === "FAILED") {
        const { count } = await prisma.platformPayment.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "FAILED" } });
        return count > 0 ? "FAILED" : done(row.status);
      }
      if (row.status === "SUCCEEDED" || row.status === "NEEDS_REVIEW") return done(row.status);

      const hold = async (problem: string): Promise<WebhookOutcome> => {
        await prisma.$transaction(async (tx) => {
          const { count } = await tx.platformPayment.updateMany({ where: { id: row.id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "NEEDS_REVIEW", problem } });
          if (count > 0) await recordAudit(tx, { action: "platform_payment.needs_review", messId: order.messId, targetType: "platform_invoice", targetId: order.invoiceId, metadata: { problem } });
        });
        return "NEEDS_REVIEW";
      };
      const invoice = await prisma.platformInvoice.findUniqueOrThrow({ where: { id: order.invoiceId }, select: { status: true, amountPaise: true } });
      if (p.currency !== "INR" || BigInt(p.amount) !== invoice.amountPaise || BigInt(p.amount) !== order.amountPaise) return hold("AMOUNT_MISMATCH");
      if (invoice.status === "VOID") return hold("INVOICE_VOID");
      if (invoice.status === "PAID") return hold("INVOICE_ALREADY_PAID");
      try {
        await prisma.$transaction(async (tx) => {
          await tx.platformPayment.updateMany({ where: { id: row.id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "SUCCEEDED" } });
          const { count } = await tx.platformInvoice.updateMany({ where: { id: order.invoiceId, status: "DUE" }, data: { status: "PAID", paidAt: new Date(p.created_at * 1000) } });
          if (count === 0) throw new AppError(409, "INVOICE_ALREADY_PAID", "already settled");
          await recordAudit(tx, { action: "platform_invoice.paid", messId: order.messId, targetType: "platform_invoice", targetId: order.invoiceId, metadata: { amountPaise: Number(invoice.amountPaise), method: p.method ?? "unknown" } });
        });
      } catch (err) {
        // A second success for the same invoice (unique index) or an invoice settled meanwhile: hold it, never apply it.
        if (isUniqueViolation(err) || (err instanceof AppError && err.code === "INVOICE_ALREADY_PAID")) {
          // A concurrent delivery of this same payment may have won: then it IS the one that paid the invoice.
          const current = await prisma.platformPayment.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } });
          return current.status === "SUCCEEDED" ? "PAID" : hold("INVOICE_ALREADY_PAID");
        }
        throw err;
      }
      return "PAID";
    },

    /** OPERATOR: every mess's invoice for a month (or all), for reconciliation across tenants. */
    async report(month?: string) {
      const where = month ? { periodStart: new Date(`${monthBounds(month).start}T00:00:00Z`) } : {};
      const rows = await prisma.platformInvoice.findMany({
        where, orderBy: [{ periodStart: "desc" }, { messId: "asc" }],
        include: { mess: { select: { name: true } }, payments: { select: { status: true } } },
      });
      return rows.map((r) => ({
        invoiceId: r.id, messId: r.messId, messName: r.mess.name, month: day(r.periodStart).slice(0, 7), billableStudents: r.billableStudents,
        amountPaise: paiseToJson(r.amountPaise), status: r.status, dueOn: day(r.dueOn), paidAt: r.paidAt?.toISOString() ?? null,
        needsReview: r.payments.filter((p) => p.status === "NEEDS_REVIEW").length,
      }));
    },
  };
}

export type PlatformBillingService = ReturnType<typeof createPlatformBillingService>;
