import { MENU_SHARE, type MenuShareResponse, type PublicMenuResponse } from "@aaharvatika/shared";
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { addDays } from "./domain/calendar.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "./menu-tx.js";
import type { PublishedMenuService } from "./published-menu.service.js";

/** One answer for a malformed, unknown, revoked or not-yet-approved link: nothing to tell apart. */
const linkNotFound = () => new AppError(404, "MENU_LINK_NOT_FOUND", "This menu link is not active. Ask your mess for the current link.");

/**
 * The student menu link. The messwala turns it on (a random 128-bit token, never the time-ordered mess id),
 * rotates it (the old link stops working at once) or turns it off. Anyone holding a live link of an APPROVED
 * mess reads that mess's published menus through the one allow-listed published-menu read: no drafts,
 * templates, authors, history, students or staff, and never another mess.
 */
export function createMenuShareService(prisma: PrismaClient, published: PublishedMenuService, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);

  async function setToken(tenant: TenantContext, token: string | null, actor: Actor): Promise<MenuShareResponse> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { menuShareToken: true } });
      if (token === null && before.menuShareToken === null) return { enabled: false, token: null };
      await tx.mess.update({ where: { id: tenant.messId }, data: { menuShareToken: token } });
      await recordAudit(tx, {
        action: token === null ? "menu.share_link_disabled" : before.menuShareToken === null ? "menu.share_link_enabled" : "menu.share_link_rotated",
        actorUserId: actor.userId,
        messId: tenant.messId,
        targetType: "mess",
        targetId: tenant.messId,
        ipAddress: actor.ipAddress,
      });
      return { enabled: token !== null, token };
    });
  }

  return {
    async get(tenant: TenantContext): Promise<MenuShareResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { menuShareToken: true } });
      return { enabled: mess.menuShareToken !== null, token: mess.menuShareToken };
    },

    /** Turns the link on, or replaces it with a new one (the old link stops working). */
    rotate: (tenant: TenantContext, actor: Actor) => setToken(tenant, randomBytes(16).toString("base64url"), actor),

    disable: (tenant: TenantContext, actor: Actor) => setToken(tenant, null, actor),

    /**
     * One week of published menus for a link, starting at `from` (default: the mess's today). `from` is
     * clamped so the week stays within [today − maxDaysBack, today + maxDaysAhead − 1].
     */
    async read(token: string, from: string | undefined): Promise<PublicMenuResponse> {
      if (!MENU_SHARE.tokenPattern.test(token)) throw linkNotFound();
      const mess = await prisma.mess.findFirst({ where: { menuShareToken: token, status: { not: "SUSPENDED" } }, select: { id: true, timeZone: true } });
      if (!mess) throw linkNotFound();
      const { businessDate } = await readClock(prisma, mess.timeZone, options);
      const earliest = addDays(businessDate, -MENU_SHARE.maxDaysBack);
      const latest = addDays(businessDate, MENU_SHARE.maxDaysAhead - 1);
      const lastStart = addDays(latest, -(MENU_SHARE.days - 1));
      const start = from === undefined ? businessDate : from < earliest ? earliest : from > lastStart ? lastStart : from;
      const menus = await published.forResolvedMess(mess.id, { from: start, to: addDays(start, MENU_SHARE.days - 1) });
      return {
        mess: { name: menus.mess.name },
        now: menus.now,
        businessDate: menus.businessDate,
        timeZone: menus.timeZone,
        range: { from: start, to: addDays(start, MENU_SHARE.days - 1), earliest, latest },
        days: menus.days,
      };
    },
  };
}

export type MenuShareService = ReturnType<typeof createMenuShareService>;
