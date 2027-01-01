import { randomBytes } from "node:crypto";
import { KITCHEN_QR, type KitchenQrKitchenView, type KitchenQrView, type PublicKitchenQrResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { qrMatrix } from "../meals/manual-pass.service.js";
import type { Actor } from "../mess/mess.service.js";

/** The same answer for a token that never existed, one that was revoked, one that was replaced, and one of a suspended mess. */
const qrNotFound = () => AppError.notFound("This QR code is not valid. Ask the mess for the current one");

/**
 * The Kitchen QR: one per mess at a time. Its token names the MESS only. It is NOT a credential and says nothing about
 * any student: scanning it opens the entry page of that mess, where each student still proves their own phone. Replacing
 * it revokes the old one in the same transaction (printed copies stop working at once); the database allows only one
 * active QR per mess.
 */
export function createKitchenQrService(prisma: PrismaClient, options: { now?: () => Date; appBaseUrl?: string | null } = {}) {
  const now = options.now ?? (() => new Date());
  const appBaseUrl = options.appBaseUrl ?? null;
  const shape = (row: { id: string; token: string; createdAt: Date }): NonNullable<KitchenQrView["qr"]> => {
    const url = appBaseUrl ? `${appBaseUrl.replace(/\/+$/, "")}/k/${row.token}` : null;
    return { id: row.id, token: row.token, createdAt: row.createdAt.toISOString(), url, matrix: url ? qrMatrix(url) : null };
  };
  const view = async (messId: string): Promise<KitchenQrView> => {
    const row = await prisma.messKitchenQr.findFirst({ where: { messId, revokedAt: null }, select: { id: true, token: true, createdAt: true } });
    return { qr: row ? shape(row) : null };
  };
  /** Locks the mess row, so two simultaneous replacements queue instead of colliding on the one-active index. */
  async function lockMess(tx: Prisma.TransactionClient, messId: string) {
    await tx.$queryRaw`SELECT id FROM messes WHERE id = ${messId}::uuid FOR UPDATE`;
  }

  return {
    get: (tenant: TenantContext) => view(tenant.messId),

    /** Creates the first QR, or replaces the active one. */
    async regenerate(tenant: TenantContext, actor: Actor): Promise<KitchenQrView> {
      await prisma.$transaction(async (tx) => {
        await lockMess(tx, tenant.messId);
        const at = now();
        const revoked = await tx.messKitchenQr.updateMany({ where: { messId: tenant.messId, revokedAt: null }, data: { revokedAt: at, revokedById: actor.userId } });
        const created = await tx.messKitchenQr.create({ data: { messId: tenant.messId, token: randomBytes(16).toString("base64url"), createdById: actor.userId }, select: { id: true } });
        await recordAudit(tx, { action: "kitchen_qr.created", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { qrId: created.id, replaced: revoked.count > 0 }, ipAddress: actor.ipAddress });
      });
      return view(tenant.messId);
    },

    /** The kitchen staff's own read of their mess's QR (the one the messwala prints). */
    async forKitchen(tenant: TenantContext): Promise<KitchenQrKitchenView> {
      const [qr, mess] = await Promise.all([view(tenant.messId), prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { name: true } })]);
      return { messName: mess.name, ...qr };
    },

    /** Turns the QR off; a printed copy stops working until a new one is made. */
    async revoke(tenant: TenantContext, actor: Actor): Promise<KitchenQrView> {
      await prisma.$transaction(async (tx) => {
        await lockMess(tx, tenant.messId);
        const active = await tx.messKitchenQr.findFirst({ where: { messId: tenant.messId, revokedAt: null }, select: { id: true } });
        if (!active) return;
        await tx.messKitchenQr.update({ where: { id: active.id }, data: { revokedAt: now(), revokedById: actor.userId } });
        await recordAudit(tx, { action: "kitchen_qr.revoked", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { qrId: active.id }, ipAddress: actor.ipAddress });
      });
      return view(tenant.messId);
    },

    /** Token → mess. Only the ACTIVE QR of a non-suspended mess resolves. */
    async resolve(token: string): Promise<{ messId: string; messName: string; qrId: string }> {
      if (!KITCHEN_QR.tokenPattern.test(token)) throw qrNotFound();
      const row = await prisma.messKitchenQr.findFirst({ where: { token, revokedAt: null, mess: { status: { not: "SUSPENDED" } } }, select: { id: true, mess: { select: { id: true, name: true } } } });
      if (!row) throw qrNotFound();
      return { messId: row.mess.id, messName: row.mess.name, qrId: row.id };
    },

    async publicInfo(token: string, otpAvailable: boolean): Promise<PublicKitchenQrResponse> {
      const mess = await this.resolve(token);
      return { messName: mess.messName, otpAvailable };
    },
  };
}

export type KitchenQrService = ReturnType<typeof createKitchenQrService>;
