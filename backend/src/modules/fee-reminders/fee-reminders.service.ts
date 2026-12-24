import type {
  FeeReminderBlock,
  FeeReminderDelivery,
  FeeReminderItem,
  FeeReminderListResponse,
  FeeReminderQuery,
  FeeReminderStatus,
  FeeReminderStatusResponse,
  SendFeeRemindersRequest,
  SendFeeRemindersResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { resolveDelivery, type DeliveryFlag } from "../whatsapp/whatsapp.service.js";
import { feeReminderText } from "./text.js";

const CHARGES = ["PLAN_FEE", "FEE_PRORATION", "ADDON_CHARGE"];

interface FeeRow {
  id: string;
  display_name: string | null;
  phone: string | null;
  confirmed: boolean;
  opted_out: boolean;
  balance: bigint;
  before: bigint;
  charged: bigint;
  paid: bigint;
  last_payment: Date | null;
}
const n = (v: bigint) => Number(v);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** The current month (YYYY-MM) in the mess's time zone. */
export async function currentMonth(prisma: PrismaClient, messId: string): Promise<{ month: string; name: string }> {
  const [row] = await prisma.$queryRaw<{ month: string; name: string }[]>`
    SELECT to_char((now() AT TIME ZONE time_zone)::date, 'YYYY-MM') AS month, name FROM messes WHERE id = ${messId}::uuid`;
  if (!row) throw AppError.notFound("Mess not found");
  return row;
}

/**
 * Students of one mess who owe money, from the ledger, as at the end of `month`. One member when `memberId` is given.
 * Only active students (a student who left or whose number was marked wrong is not reminded).
 */
export async function readFees(prisma: PrismaClient, messId: string, month: string, memberId?: string): Promise<FeeRow[]> {
  const start = `${month}-01`;
  return prisma.$queryRaw<FeeRow[]>`
    WITH bounds AS (SELECT ${start}::date AS s, (${start}::date + interval '1 month' - interval '1 day')::date AS e)
    SELECT m.id::text, m.display_name, u.phone,
           (m.whatsapp_confirmed_at IS NOT NULL) AS confirmed, (m.whatsapp_opted_out_at IS NOT NULL) AS opted_out,
           COALESCE(sum(l.amount_paise) FILTER (WHERE l.posted_on <= b.e), 0)::bigint AS balance,
           COALESCE(sum(l.amount_paise) FILTER (WHERE l.posted_on < b.s), 0)::bigint AS before,
           COALESCE(sum(l.amount_paise) FILTER (WHERE l.posted_on BETWEEN b.s AND b.e AND l.entry_type::text = ANY(${CHARGES}::text[])), 0)::bigint AS charged,
           COALESCE(-sum(l.amount_paise) FILTER (WHERE l.posted_on BETWEEN b.s AND b.e AND l.entry_type = 'PAYMENT'), 0)::bigint AS paid,
           (SELECT max(p.received_on) FROM payments p WHERE p.mess_id = m.mess_id AND p.member_id = m.id AND p.received_on <= b.e) AS last_payment
      FROM mess_members m
      JOIN users u ON u.id = m.user_id
      CROSS JOIN bounds b
      LEFT JOIN ledger_entries l ON l.mess_id = m.mess_id AND l.member_id = m.id
     WHERE m.mess_id = ${messId}::uuid AND m.role = 'STUDENT' AND m.deactivated_at IS NULL AND m.wrong_number_at IS NULL
       AND (${memberId ?? null}::uuid IS NULL OR m.id = ${memberId ?? null}::uuid)
     GROUP BY m.id, u.phone, b.s, b.e
    HAVING COALESCE(sum(l.amount_paise) FILTER (WHERE l.posted_on <= b.e), 0) > 0
     ORDER BY lower(m.display_name), m.id`;
}

const statusOf = (r: FeeRow): FeeReminderStatus => (r.before > 0n ? "OVERDUE" : r.paid > 0n ? "PARTIALLY_PAID" : "UNPAID");

const deliveryOf = (status: string, detail: string | null): FeeReminderDelivery =>
  status === "CANCELLED" ? "UNSUPPORTED" : status === "FAILED" && detail === "UNSUPPORTED" ? "UNSUPPORTED" : (status as FeeReminderDelivery);

export interface FeeReminderDeps {
  /** Per-mess: is this mess's own WhatsApp number connected and able to send? */
  connected: DeliveryFlag;
  /** An approved template is configured for fee reminders (otherwise only students who wrote in the last 24 hours can be reached). */
  templateConfigured: boolean;
}

export function createFeeReminderService(prisma: PrismaClient, deps: FeeReminderDeps) {
  const block = (r: FeeRow, connected: boolean): FeeReminderBlock | null =>
    !connected ? "NOT_CONNECTED" : !r.phone ? "NO_PHONE" : r.opted_out ? "OPTED_OUT" : !r.confirmed ? "NO_CONSENT" : null;

  return {
    async list(tenant: TenantContext, q: FeeReminderQuery): Promise<FeeReminderListResponse> {
      const here = await currentMonth(prisma, tenant.messId);
      const month = q.month ?? here.month;
      const connected = await resolveDelivery(deps.connected, tenant.messId);
      const rows = await readFees(prisma, tenant.messId, month, q.memberId);
      const last = rows.length
        ? await prisma.whatsAppMessage.findMany({
            where: { messId: tenant.messId, kind: "FEE_REMINDER", memberId: { in: rows.map((r) => r.id) } },
            orderBy: { createdAt: "desc" },
            select: { id: true, memberId: true, status: true, detail: true, createdAt: true },
          })
        : [];
      const latest = new Map<string, (typeof last)[number]>();
      for (const m of last) if (!latest.has(m.memberId)) latest.set(m.memberId, m);

      const items: FeeReminderItem[] = rows
        .map((r): FeeReminderItem => {
          const blocked = block(r, connected);
          const outstanding = n(r.balance);
          const total = r.charged > 0n ? n(r.charged) : null;
          const lr = latest.get(r.id);
          return {
            memberId: r.id,
            studentName: r.display_name ?? "",
            phone: r.phone,
            month,
            totalFeePaise: total,
            paidPaise: n(r.paid),
            outstandingPaise: outstanding,
            carriedOverPaise: Math.max(0, n(r.before)),
            status: statusOf(r),
            dueDate: null,
            lastPaymentDate: r.last_payment ? ymd(r.last_payment) : null,
            canSend: blocked === null,
            blockedBy: blocked,
            message: feeReminderText({ name: r.display_name ?? "", month, totalPaise: total, outstandingPaise: outstanding }),
            lastReminder: lr ? { messageId: lr.id, status: deliveryOf(lr.status, lr.detail), at: lr.createdAt.toISOString() } : null,
          };
        })
        .filter((i) => (q.status ? i.status === q.status : true) && (q.minOutstandingPaise ? i.outstandingPaise >= q.minOutstandingPaise : true));

      return {
        messName: here.name,
        month,
        items,
        totals: {
          students: items.length,
          outstandingPaise: items.reduce((s, i) => s + i.outstandingPaise, 0),
          overdueStudents: items.filter((i) => i.status === "OVERDUE").length,
          sendable: items.filter((i) => i.canSend).length,
        },
        whatsapp: { connected, templateConfigured: deps.templateConfigured },
      };
    },

    /**
     * Queues one reminder per chosen student (never one group message). Students are re-read here: the browser's list
     * is not trusted, so a student who has since paid, left or opted out is not messaged. One reminder per student per
     * month per day: a second click the same day returns the first message instead of sending again.
     */
    async send(tenant: TenantContext, input: SendFeeRemindersRequest, actorUserId: string, ipAddress?: string): Promise<SendFeeRemindersResponse> {
      const here = await currentMonth(prisma, tenant.messId);
      const month = input.month ?? here.month;
      const connected = await resolveDelivery(deps.connected, tenant.messId);
      const owing = new Map((await readFees(prisma, tenant.messId, month)).map((r) => [r.id, r]));
      const names = new Map(
        (await prisma.messMember.findMany({ where: { messId: tenant.messId, id: { in: input.memberIds }, role: "STUDENT" }, select: { id: true, displayName: true } })).map((m) => [m.id, m.displayName ?? ""]),
      );
      const today = ymd(new Date());
      const results: SendFeeRemindersResponse["results"] = [];
      for (const memberId of [...new Set(input.memberIds)]) {
        const name = names.get(memberId);
        if (name === undefined) continue; // not a student of this mess: ignored, never reported (no cross-mess probing)
        const row = owing.get(memberId);
        if (!row) {
          results.push({ memberId, studentName: name, outcome: "NOT_DUE", reason: null, messageId: null });
          continue;
        }
        const blocked = block(row, connected);
        if (blocked) {
          results.push({ memberId, studentName: name, outcome: "UNSUPPORTED", reason: blocked, messageId: null });
          continue;
        }
        const dedupeKey = `fee:${memberId}:${month}:${today}`;
        const made = await prisma.whatsAppMessage.createManyAndReturn({
          data: [{ messId: tenant.messId, memberId, kind: "FEE_REMINDER", dedupeKey, date: new Date(`${month}-01T00:00:00Z`) }],
          skipDuplicates: true,
          select: { id: true },
        });
        const existing = made[0] ?? (await prisma.whatsAppMessage.findFirst({ where: { messId: tenant.messId, dedupeKey }, select: { id: true } }));
        results.push({ memberId, studentName: name, outcome: made[0] ? "QUEUED" : "ALREADY_SENT_TODAY", reason: null, messageId: existing?.id ?? null });
      }
      const count = (o: string) => results.filter((r) => r.outcome === o).length;
      if (count("QUEUED") > 0) {
        // Counts only: no names, numbers or amounts in the audit record.
        await recordAudit(prisma, { action: "fee_reminders.queued", actorUserId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, ipAddress, metadata: { month, queued: count("QUEUED"), unsupported: count("UNSUPPORTED") } });
      }
      return { results, totals: { queued: count("QUEUED"), alreadySent: count("ALREADY_SENT_TODAY"), unsupported: count("UNSUPPORTED"), notDue: count("NOT_DUE") } };
    },

    /** The real delivery state of reminders this mess queued. Only this mess's messages are ever read. */
    async status(tenant: TenantContext, ids: string[]): Promise<FeeReminderStatusResponse> {
      const rows = await prisma.whatsAppMessage.findMany({
        where: { messId: tenant.messId, kind: "FEE_REMINDER", id: { in: ids.slice(0, 300) } },
        select: { id: true, memberId: true, status: true, detail: true, lastError: true, sentAt: true, deliveredAt: true, readAt: true, failedAt: true, createdAt: true },
      });
      return {
        items: rows.map((r) => ({
          messageId: r.id,
          memberId: r.memberId,
          status: deliveryOf(r.status, r.detail),
          error: r.lastError ?? (r.status === "CANCELLED" ? r.detail : null),
          at: (r.readAt ?? r.deliveredAt ?? r.sentAt ?? r.failedAt ?? r.createdAt).toISOString(),
        })),
      };
    },
  };
}
export type FeeReminderService = ReturnType<typeof createFeeReminderService>;
