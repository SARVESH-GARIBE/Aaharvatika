import { listStudentsQuerySchema, PERMISSIONS, ROLE_PERMISSIONS, STOCK_UNIT_LABELS, type Permission, type StockUnit } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { createAnalyticsService } from "../analytics/analytics.service.js";
import { createAttendanceService } from "../attendance/attendance.service.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { createLedgerService } from "../billing/ledger.service.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { createInventoryService } from "../inventory/inventory.service.js";
import { fromDbDate, toDbDate } from "../menus/menu-read.js";
import { getPublishedMenus, singleDay } from "../menus/published-menu.service.js";
import { createMessService } from "../mess/mess.service.js";
import { createTodayService } from "../operations/today.service.js";
import { createShortageService } from "../shortages/shortage.service.js";
import { createStudentService } from "../students/student.service.js";
import { menuText } from "./info-text.js";
import { operationResultText,
  actionResultText,
  askShortageText,
  askUsageText,
  attendanceText,
  ownerDuesText,
  revenueText,
  shortagesText,
  stockText,
  studentText,
  todayText,
  type ActionFacts,
} from "./owner-text.js";

/**
 * The read side of the messwala's WhatsApp questions (Phase 2A). It answers from the SAME services the dashboard uses,
 * for ONE mess, with a tenant built here from the user's LIVE membership (never from the message text, never cached):
 * `loadOwnerAccess` is the single gate, and both the inbound router and the sender go through it.
 *
 * Read-only: nothing in this file writes. Only a narrow projection leaves it: names and totals, never a phone number,
 * a ledger entry or an id.
 */

/** The reply topics that read a mess's data, and the permission each needs (checked against the live role). */
export const OWNER_TOPIC_PERMISSION = {
  TODAY: PERMISSIONS.MEALS_VIEW,
  ATTENDANCE: PERMISSIONS.ATTENDANCE_MANAGE,
  REVENUE: PERMISSIONS.BILLING_VIEW,
  DUES: PERMISSIONS.BILLING_VIEW,
  STUDENT: PERMISSIONS.STUDENTS_VIEW,
  MENU: PERMISSIONS.MENUS_MANAGE,
  STOCK: PERMISSIONS.INVENTORY_MANAGE,
  SHORTAGES: PERMISSIONS.SHORTAGES_AUTHORIZE,
} as const satisfies Record<string, Permission>;

export type OwnerDataTopic = keyof typeof OWNER_TOPIC_PERMISSION;
export const isOwnerDataTopic = (v: unknown): v is OwnerDataTopic => typeof v === "string" && Object.prototype.hasOwnProperty.call(OWNER_TOPIC_PERMISSION, v);

export interface OwnerAccess {
  messId: string;
  messName: string;
  membershipId: string;
  tenant: TenantContext;
}

/**
 * The messes this USER may be answered for right now: an ACTIVE account, an ACTIVE mess, and a live MESSWALA
 * membership (not deactivated, not a wrong-number record). Kitchen staff and students are never included, whatever
 * else they can do on the dashboard or over WhatsApp. Sorted by name, then id, so "MESS 2" means the same thing
 * every time.
 */
export async function loadOwnerAccesses(prisma: Pick<PrismaClient, "messMember">, userId: string): Promise<OwnerAccess[]> {
  const rows = await prisma.messMember.findMany({
    where: { userId, role: "MESSWALA", deactivatedAt: null, wrongNumberAt: null, user: { status: "ACTIVE" }, mess: { status: { not: "SUSPENDED" } } },
    select: { id: true, messId: true, role: true, mess: { select: { name: true } } },
    orderBy: [{ mess: { name: "asc" } }, { messId: "asc" }],
  });
  return rows.map((r) => ({
    messId: r.messId,
    messName: r.mess.name,
    membershipId: r.id,
    tenant: { messId: r.messId, membershipId: r.id, role: r.role, permissions: ROLE_PERMISSIONS[r.role] },
  }));
}

export interface StaffAccess {
  messId: string;
  messName: string;
  membershipId: string;
}

/** The user's live KITCHEN_STAFF membership of one mess. Grants their own attendance and nothing an owner may do. */
export async function loadStaffAccess(prisma: Pick<PrismaClient, "messMember">, userId: string, messId: string): Promise<StaffAccess | null> {
  if (!userId || !messId) return null;
  const row = await prisma.messMember.findFirst({
    where: { userId, messId, role: "KITCHEN_STAFF", deactivatedAt: null, wrongNumberAt: null, user: { status: "ACTIVE" }, mess: { status: { not: "SUSPENDED" } } },
    select: { id: true, mess: { select: { name: true } } },
  });
  return row ? { messId, messName: row.mess.name, membershipId: row.id } : null;
}

/**
 * A delivery partner's live standing in ONE mess: an active DELIVERY_PARTNER membership of a mess that is not suspended,
 * for an active account. The only gate for the partner's WhatsApp commands, checked on arrival and again before every
 * reply. Nothing else about the person (owner or kitchen access elsewhere) widens it.
 */
export async function loadPartnerAccess(prisma: Pick<PrismaClient, "messMember">, userId: string, messId: string): Promise<StaffAccess | null> {
  if (!userId || !messId) return null;
  const row = await prisma.messMember.findFirst({
    where: { userId, messId, role: "DELIVERY_PARTNER", deactivatedAt: null, wrongNumberAt: null, user: { status: "ACTIVE" }, mess: { status: { not: "SUSPENDED" } } },
    select: { id: true, mess: { select: { name: true } } },
  });
  return row ? { messId, messName: row.mess.name, membershipId: row.id } : null;
}

/** What each confirmed action needs, checked against the live role both when it is asked for and when it is confirmed. */
export const OWNER_ACTION_PERMISSION = {
  SHORTAGE_AUTHORIZE: PERMISSIONS.SHORTAGES_AUTHORIZE,
  SHORTAGE_DISMISS: PERMISSIONS.SHORTAGES_AUTHORIZE,
  STOCK_USAGE: PERMISSIONS.INVENTORY_MANAGE,
  // Asked for in free text (agents/owner-operations.ts).
  STOCK_ADD: PERMISSIONS.INVENTORY_MANAGE,
  EXPENSE_ADD: PERMISSIONS.EXPENSES_MANAGE,
  EXPENSE_EDIT: PERMISSIONS.EXPENSES_MANAGE,
  EXPENSE_DELETE: PERMISSIONS.EXPENSES_MANAGE,
  PAYMENT_ADD: PERMISSIONS.PAYMENTS_RECORD,
  MENU_SET: PERMISSIONS.MENUS_MANAGE,
  MENU_REMOVE: PERMISSIONS.MENUS_MANAGE,
  ATTENDANCE_MARK: PERMISSIONS.ATTENDANCE_MANAGE,
  COLLECTION_VOID: PERMISSIONS.MEALS_VOID,
  MEAL_TIMING: PERMISSIONS.MENUS_MANAGE,
  MESS_CITY: PERMISSIONS.MENUS_MANAGE,
  REPORT_STATUS: PERMISSIONS.SHORTAGES_AUTHORIZE,
  MEAL_CLOSE: PERMISSIONS.MENUS_MANAGE,
  MEAL_REQUEST: PERMISSIONS.BILLING_MANAGE,
  // owner-tools/: one file per feature.
  STUDENT_ADD: PERMISSIONS.STUDENTS_MANAGE,
  STUDENT_RENAME: PERMISSIONS.STUDENTS_MANAGE,
  STUDENT_DEACTIVATE: PERMISSIONS.STUDENTS_MANAGE,
  STUDENT_REACTIVATE: PERMISSIONS.STUDENTS_MANAGE,
  STUDENT_WRONG_NUMBER: PERMISSIONS.STUDENTS_MANAGE,
  JOIN_DECISION: PERMISSIONS.STUDENTS_MANAGE,
  PLAN_ASSIGN: PERMISSIONS.BILLING_MANAGE,
  PLAN_CHANGE: PERMISSIONS.BILLING_MANAGE,
  PLAN_END: PERMISSIONS.BILLING_MANAGE,
  FEE_REMINDERS: PERMISSIONS.BILLING_MANAGE,
  MEAL_SKIP: PERMISSIONS.BILLING_MANAGE,
  GUEST_ADD: PERMISSIONS.BILLING_MANAGE,
  GUEST_SERVED: PERMISSIONS.BILLING_MANAGE,
  GUEST_PAYMENT: PERMISSIONS.PAYMENTS_RECORD,
  GUEST_CANCEL: PERMISSIONS.BILLING_MANAGE,
  GUEST_PRICE: PERMISSIONS.BILLING_MANAGE,
  STOCK_PURCHASE: PERMISSIONS.INVENTORY_MANAGE,
  STOCK_WASTE: PERMISSIONS.INVENTORY_MANAGE,
  STOCK_COUNT: PERMISSIONS.INVENTORY_MANAGE,
  STOCK_ITEM_ADD: PERMISSIONS.INVENTORY_MANAGE,
  STOCK_LOW_LEVEL: PERMISSIONS.INVENTORY_MANAGE,
  DAY_CLOSE: PERMISSIONS.MENUS_MANAGE,
  CLOSURE_LIFT: PERMISSIONS.MENUS_MANAGE,
  WEEKLY_OFF: PERMISSIONS.MENUS_MANAGE,
  WEEKLY_OFF_END: PERMISSIONS.MENUS_MANAGE,
  MEAL_TYPE_ADD: PERMISSIONS.MENUS_MANAGE,
  MEAL_TYPE_RENAME: PERMISSIONS.MENUS_MANAGE,
  MEAL_TYPE_ARCHIVE: PERMISSIONS.MENUS_MANAGE,
  MENU_PUBLISH: PERMISSIONS.MENUS_MANAGE,
  MENU_WITHDRAW: PERMISSIONS.MENUS_MANAGE,
  TRIP_CREATE: PERMISSIONS.DELIVERY_MANAGE,
  TRIP_CANCEL: PERMISSIONS.DELIVERY_MANAGE,
  TRIP_COMPLETE: PERMISSIONS.DELIVERY_MANAGE,
  STOP_CONFIRM: PERMISSIONS.DELIVERY_MANAGE,
  STAFF_REMOVE: PERMISSIONS.MEMBERS_MANAGE,
  STAFF_RESTORE: PERMISSIONS.MEMBERS_MANAGE,
  ANNOUNCEMENT: PERMISSIONS.SHORTAGES_AUTHORIZE,
} as const satisfies Record<string, Permission>;
export type OwnerActionKind = keyof typeof OWNER_ACTION_PERMISSION;
/** The kinds agents/owner-operations.ts can carry out: everything but the shortage decisions. */
export type OwnerOperationKind = Exclude<OwnerActionKind, "SHORTAGE_AUTHORIZE" | "SHORTAGE_DISMISS">;
/** A confirmation request lives this long. */
export const WHATSAPP_OWNER_ACTION_TTL_MINUTES = 10;

/** The shortages waiting for a decision today, in the order the SHORTAGES list numbers them (oldest first). */
export async function reportedShortages(prisma: PrismaClient, messId: string, options: BillingOptions = {}) {
  const { businessDate } = await readMessToday(prisma, messId, options);
  return prisma.mealShortage.findMany({
    where: { messId, date: toDbDate(businessDate), status: "REPORTED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, itemNames: true, mealType: { select: { name: true } } },
  });
}

export interface OwnerActionRow {
  id: string;
  kind: string;
  params: unknown;
  code: string | null;
  result: string | null;
}

const param = (params: unknown, key: string): string | null => {
  const v = typeof params === "object" && params !== null ? (params as Record<string, unknown>)[key] : undefined;
  return typeof v === "string" ? v : null;
};
export const actionParam = param;

export interface OwnerRequest {
  topic: OwnerDataTopic;
  access: OwnerAccess;
  /** MENU: the mess's calendar date asked for. */
  date: string | null;
  /** STUDENT: what the messwala typed. */
  arg: string | null;
}

export function createOwnerInfoReader(prisma: PrismaClient, options: BillingOptions = {}) {
  const closures = createClosureLookup(prisma);
  const ledger = createLedgerService(prisma, options);
  const today = createTodayService(prisma, options);
  const attendance = createAttendanceService(prisma, options);
  const analytics = createAnalyticsService(prisma, ledger, options);
  const inventory = createInventoryService(prisma, options);
  const students = createStudentService(prisma, createMessService(prisma), options);
  const shortages = createShortageService(prisma, options);

  async function billingOn(messId: string, businessDate: string): Promise<boolean> {
    return (await prisma.billingPolicy.findFirst({ where: { messId, effectiveFrom: { lte: toDbDate(businessDate) } }, select: { id: true } })) !== null;
  }

  async function usageFacts(access: OwnerAccess, action: OwnerActionRow) {
    const itemId = param(action.params, "itemId");
    const quantity = param(action.params, "quantity");
    if (!itemId || !quantity) return null;
    const item = await inventory.get(access.tenant, itemId).catch(() => null);
    return item ? { name: item.name, quantity, unitLabel: STOCK_UNIT_LABELS[item.unit as StockUnit], balance: item.balance } : null;
  }

  return {
    /**
     * The text of a confirmation request (ASK_CONFIRM) or of what happened (ACTION_RESULT), from the stored action and
     * live data of THIS mess. Returns null when it should not be sent any more (the request is no longer waiting).
     */
    async renderAction(topic: "ASK_CONFIRM" | "ACTION_RESULT", action: OwnerActionRow, access: OwnerAccess): Promise<string | null> {
      const kind = action.kind as OwnerActionKind;
      if (!(kind in OWNER_ACTION_PERMISSION) || !access.tenant.permissions.includes(OWNER_ACTION_PERMISSION[kind])) return null;
      const summary = param(action.params, "summary");
      if (summary && topic === "ACTION_RESULT") return operationResultText(access.messName, action.result ?? "FAILED", summary);
      if (topic === "ASK_CONFIRM") {
        if (action.result !== null || !action.code) return null; // already decided, expired or replaced
        if (summary) return null; // asked in the assistant's own reply, never from this queue
        if (kind === "STOCK_USAGE") {
          const f = await usageFacts(access, action);
          return f ? askUsageText(access.messName, f.name, f.quantity, f.unitLabel, f.balance, action.code) : null;
        }
        const shortage = await prisma.mealShortage.findFirst({ where: { messId: access.messId, id: param(action.params, "shortageId") ?? "" }, select: { status: true, itemNames: true, mealType: { select: { name: true } } } });
        if (!shortage || shortage.status !== "REPORTED") return null;
        return askShortageText(access.messName, kind === "SHORTAGE_AUTHORIZE", shortage.mealType.name, shortage.itemNames, action.code);
      }
      const facts: ActionFacts = { kind: kind as ActionFacts["kind"], result: action.result ?? "FAILED", messName: access.messName };
      if (kind === "STOCK_USAGE") {
        const f = await usageFacts(access, action);
        if (f) facts.item = f;
      }
      return actionResultText(facts);
    },

    /** The text to send. The caller has already checked access; the permission is checked again here. */
    async render(r: OwnerRequest): Promise<string> {
      const { tenant, messName, messId } = r.access;
      // Defence in depth: the topic's permission must be in the live role's permissions.
      if (!tenant.permissions.includes(OWNER_TOPIC_PERMISSION[r.topic])) throw new Error("OWNER_FORBIDDEN");

      switch (r.topic) {
        case "TODAY": {
          const view = await today.today(tenant, "MESSWALA");
          return todayText(
            messName,
            view.date,
            view.meals.map((m) => ({
              name: m.name,
              closed: m.closed,
              closureReason: m.closure?.reason ?? null,
              phase: m.service?.phase ?? null,
              expectedTotal: m.counts.expectedTotal,
              collected: m.counts.collected,
              remaining: m.counts.remaining,
              cooking: m.cooking.status,
            })),
            view.attention.length,
          );
        }
        case "ATTENDANCE": {
          const day = await attendance.day(tenant);
          return attendanceText(
            messName,
            day.date,
            day.staff.filter((s) => s.active).map((s) => ({ name: s.name, status: s.record?.status ?? null })),
          );
        }
        case "REVENUE": {
          const { businessDate } = await readMessToday(prisma, messId, options);
          if (!(await billingOn(messId, businessDate))) {
            return revenueText(messName, { billingOn: false, today: { paymentCount: 0, paymentPaise: 0, refundCount: 0, refundPaise: 0 }, month: { month: businessDate.slice(0, 7), receivedPaise: 0, refundedPaise: 0, billedPaise: 0 } });
          }
          const paid = await ledger.todayPayments(tenant);
          const month = await analytics.read(tenant, { from: `${businessDate.slice(0, 7)}-01`, to: businessDate });
          return revenueText(messName, {
            billingOn: true,
            today: { paymentCount: paid.payments.count, paymentPaise: paid.payments.amountPaise, refundCount: paid.refunds.count, refundPaise: paid.refunds.amountPaise },
            month: { month: businessDate.slice(0, 7), receivedPaise: month.totals.receivedPaise, refundedPaise: month.totals.refundedPaise, billedPaise: month.totals.billedPaise },
          });
        }
        case "DUES": {
          const { businessDate } = await readMessToday(prisma, messId, options);
          if (!(await billingOn(messId, businessDate))) return ownerDuesText(messName, { billingOn: false, duePaise: 0, owing: 0, top: [] });
          const accounts = await ledger.listAccounts(tenant, "due");
          const owing = accounts.accounts.filter((a) => a.balancePaise > 0).sort((a, b) => b.balancePaise - a.balancePaise || a.studentName.localeCompare(b.studentName));
          return ownerDuesText(messName, {
            billingOn: true,
            duePaise: accounts.totals.duePaise,
            owing: owing.length,
            top: owing.slice(0, 5).map((a) => ({ name: a.studentName, duePaise: a.balancePaise })),
          });
        }
        case "STUDENT": {
          const query = r.arg ?? "";
          const found = await students.list(tenant, listStudentsQuerySchema.parse({ q: query, status: "all", limit: 5 }));
          let balance: number | null = null;
          const only = found.items.length === 1 && found.total === 1 ? found.items[0] : undefined;
          if (only && tenant.permissions.includes(PERMISSIONS.BILLING_VIEW)) {
            const { businessDate } = await readMessToday(prisma, messId, options);
            if (await billingOn(messId, businessDate)) {
              const account = await ledger.getAccount(tenant, only.id);
              balance = account.duePaise > 0 ? account.duePaise : -account.creditPaise;
            }
          }
          return studentText(
            messName,
            query,
            found.items.map((s) => ({ name: s.name, status: s.status, whatsappConfirmed: s.whatsappConfirmed, balancePaise: found.items.length === 1 ? balance : null })),
            found.total,
          );
        }
        case "MENU": {
          if (!r.date) throw new Error("A MENU message needs its date");
          const view = singleDay(await getPublishedMenus(prisma, messId, { from: r.date, to: r.date }, { closures, clock: options }));
          return menuText(messName, view, view.date === view.businessDate ? "today" : "tomorrow");
        }
        case "SHORTAGES": {
          const waiting = await reportedShortages(prisma, messId, options);
          const all = await shortages.list(tenant);
          return shortagesText(
            messName,
            waiting.map((w, i) => ({ n: i + 1, mealName: w.mealType.name, itemNames: w.itemNames })),
            all.items.filter((s) => s.status !== "REPORTED").length,
          );
        }
        case "STOCK": {
          const list = await inventory.list(tenant, "exclude");
          const low = list.items.filter((i) => i.low).slice(0, 8);
          return stockText(messName, low.map((i) => ({ name: i.name, balance: i.balance, unit: String(i.unit).toLowerCase(), lowStockLevel: i.lowStockLevel })), list.lowCount, list.items.length);
        }
      }
    },
  };
}

export type OwnerInfoReader = ReturnType<typeof createOwnerInfoReader>;
