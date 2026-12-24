import type { TenantContext } from "../../shared/http/request-context.js";
import type { PrismaClient } from "../../config/database.js";
import { createLedgerService } from "../billing/ledger.service.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { createSubscriptionService } from "../billing/subscription.service.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { getPublishedMenus, singleDay } from "../menus/published-menu.service.js";
import { toDbDate } from "../menus/menu-read.js";
import { issueStudentLoginCode, loginCodeText } from "../student-login/student-login-code.js";
import { duesText, helpText, menuText, paymentsText, planText, timingsText, type PlanFact } from "./info-text.js";

/**
 * The read side of a student's WhatsApp questions (Phase 1). It answers from the SAME services the panel uses
 * (published menus, ledger, subscriptions), for ONE membership whose id and mess came from the sender's verified
 * number and the queue row, never from the message text. Read-only, except LOGIN, which makes a one-time sign-in code.
 *
 * Only a narrow projection leaves this file: the ledger's entry list is dropped here, and the subscriptions' prices
 * and item changes are not used (see info-text.ts).
 */

export const INFO_TOPICS = ["MENU", "TIMINGS", "DUES", "PLAN", "HELP", "PAYMENTS", "LOGIN"] as const;
export type InfoTopic = (typeof INFO_TOPICS)[number];
export const isInfoTopic = (v: unknown): v is InfoTopic => typeof v === "string" && (INFO_TOPICS as readonly string[]).includes(v);

export interface InfoRequest {
  messId: string;
  memberId: string;
  messName: string;
  topic: InfoTopic;
  /** MENU and TIMINGS: the mess's calendar date that was asked for (YYYY-MM-DD). */
  date: string | null;
  /** PAYMENTS: which part of a long history. */
  page?: number | null;
}

export function createStudentInfoReader(prisma: PrismaClient, options: BillingOptions = {}) {
  const closures = createClosureLookup(prisma);
  const ledger = createLedgerService(prisma, options);
  const subscriptions = createSubscriptionService(prisma, options);

  /** The student's own membership as the billing services' tenant: no permissions, never taken from a request. */
  const tenantOf = (messId: string, memberId: string): TenantContext => ({ messId, membershipId: memberId, role: "STUDENT", permissions: [] });

  async function menuView(messId: string, date: string) {
    return singleDay(await getPublishedMenus(prisma, messId, { from: date, to: date }, { closures, clock: options }));
  }

  /** Every payment of this one student, newest first. Shown even if the mess has since stopped billing. */
  async function paymentsOf(messId: string, memberId: string) {
    const { payments } = await ledger.getAccount(tenantOf(messId, memberId), memberId);
    return [...payments].sort((a, b) => b.receivedOn.localeCompare(a.receivedOn) || b.createdAt.localeCompare(a.createdAt));
  }

  return {
    paymentsOf,

    /** The text to send. Throws only for a database failure (the queue retries). */
    async render(r: InfoRequest): Promise<string> {
      switch (r.topic) {
        case "HELP":
          return helpText(r.messName);
        case "LOGIN": {
          // The code is made now and exists in plain text only in this reply; a retry makes a fresh one.
          const member = await prisma.messMember.findFirst({ where: { messId: r.messId, id: r.memberId }, select: { userId: true } });
          if (!member) throw new Error("Membership not found");
          return loginCodeText(r.messName, await issueStudentLoginCode(prisma, member.userId));
        }
        case "MENU":
        case "TIMINGS": {
          if (!r.date) throw new Error("A MENU or TIMINGS message needs its date");
          const view = await menuView(r.messId, r.date);
          const relative = view.date === view.businessDate ? "today" : "tomorrow";
          return r.topic === "MENU" ? menuText(r.messName, view, relative) : timingsText(r.messName, view, relative);
        }
        case "DUES": {
          const { businessDate } = await readMessToday(prisma, r.messId, options);
          const policy = await prisma.billingPolicy.findFirst({ where: { messId: r.messId, effectiveFrom: { lte: toDbDate(businessDate) } }, select: { id: true } });
          if (!policy) return duesText(r.messName, { billingOn: false, duePaise: 0, creditPaise: 0, lastPayment: null });
          const account = await ledger.getAccount(tenantOf(r.messId, r.memberId), r.memberId);
          const last = account.payments
            .filter((p) => !p.reversed)
            .sort((a, b) => (a.receivedOn === b.receivedOn ? b.createdAt.localeCompare(a.createdAt) : b.receivedOn.localeCompare(a.receivedOn)))[0];
          return duesText(r.messName, {
            billingOn: true,
            duePaise: account.duePaise,
            creditPaise: account.creditPaise,
            lastPayment: last ? { amountPaise: last.amountPaise, receivedOn: last.receivedOn } : null,
          });
        }
        case "PAYMENTS":
          return paymentsText(r.messName, await paymentsOf(r.messId, r.memberId), r.page ?? 1);
        case "PLAN": {
          const { subscriptions: current } = await subscriptions.list(tenantOf(r.messId, r.memberId), { memberId: r.memberId, status: "current" });
          const plans: PlanFact[] = current.flatMap((s) =>
            s.status === "ACTIVE" || s.status === "UPCOMING" ? [{ planName: s.plan.planName, status: s.status, startsOn: s.startsOn, endsOn: s.endsOn }] : [],
          );
          return planText(r.messName, plans);
        }
      }
    },
  };
}

export type StudentInfoReader = ReturnType<typeof createStudentInfoReader>;
