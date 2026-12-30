import { randomBytes } from "node:crypto";
import { KITCHEN_QR, type KitchenQrKitchenView, type KitchenQrSettings, type KitchenQrShareResponse, type KitchenQrView, type PublicKitchenQrResponse } from "@aaharvatika/shared";
import { Prisma } from "../../generated/prisma/client.js";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { qrMatrix } from "../meals/manual-pass.service.js";
import type { Actor } from "../mess/mess.service.js";

/** The same answer for a token that never existed, one that was revoked, and one whose mess is suspended. */
const qrNotFound = () => AppError.notFound("This QR code is not valid. Ask the mess for the current one");

/**
 * The kitchen QR: one per mess at a time. The token names the MESS only. It is not a credential and says nothing about
 * any student; scanning it only opens the sign-in page of that mess. Regenerating revokes the old one in the same
 * transaction (printed copies stop working at once); the database allows only one active QR per mess.
 */
export function createKitchenQrService(prisma: PrismaClient, now: () => Date = () => new Date(), appBaseUrl: string | null = null) {
  const shape = (row: { id: string; token: string; createdAt: Date; autoApprove: boolean }): NonNullable<KitchenQrView["qr"]> => {
    const url = appBaseUrl ? `${appBaseUrl.replace(/\/+$/, "")}/k/${row.token}` : null;
    return { id: row.id, token: row.token, createdAt: row.createdAt.toISOString(), url, matrix: url ? qrMatrix(url) : null, autoApprove: row.autoApprove };
  };
  const view = async (messId: string): Promise<KitchenQrView> => {
    const row = await prisma.messKitchenQr.findFirst({ where: { messId, revokedAt: null }, select: { id: true, token: true, createdAt: true, autoApprove: true } });
    return { qr: row ? shape(row) : null };
  };

  /** Locks the mess row, so two simultaneous regenerations queue instead of colliding on the one-active index. */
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
        // A replacement keeps the registration setting the messwala chose; it does not silently change it.
        const previous = await tx.messKitchenQr.findFirst({ where: { messId: tenant.messId, revokedAt: null }, select: { autoApprove: true } });
        const revoked = await tx.messKitchenQr.updateMany({ where: { messId: tenant.messId, revokedAt: null }, data: { revokedAt: at, revokedById: actor.userId } });
        const created = await tx.messKitchenQr.create({
          data: { messId: tenant.messId, token: randomBytes(16).toString("base64url"), createdById: actor.userId, autoApprove: previous?.autoApprove ?? false },
          select: { id: true },
        });
        await recordAudit(tx, { action: "kitchen_qr.created", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { qrId: created.id, replaced: revoked.count }, ipAddress: actor.ipAddress });
      });
      return view(tenant.messId);
    },

    /** The kitchen's own read of its mess's QR (the same one the messwala prints), with the mess's name for the poster. */
    async forKitchen(tenant: TenantContext): Promise<KitchenQrKitchenView> {
      const [row, mess] = await Promise.all([
        prisma.messKitchenQr.findFirst({ where: { messId: tenant.messId, revokedAt: null }, select: { id: true, token: true, createdAt: true, autoApprove: true } }),
        prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { name: true } }),
      ]);
      return { messName: mess.name, qr: row ? shape(row) : null };
    },

    /** Tells the mess's kitchen staff (an in-app notification, written with the audit row) that the QR is ready to view and print. */
    async share(tenant: TenantContext, actor: Actor): Promise<KitchenQrShareResponse> {
      const active = await prisma.messKitchenQr.findFirst({ where: { messId: tenant.messId, revokedAt: null }, select: { id: true } });
      if (!active) throw AppError.conflict("KITCHEN_QR_MISSING", "Create the kitchen QR code first");
      const recipients = await prisma.messMember.count({ where: { messId: tenant.messId, role: "KITCHEN_STAFF", deactivatedAt: null } });
      await prisma.$transaction((tx) => recordAudit(tx, { action: "kitchen_qr.shared", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { qrId: active.id, recipients }, ipAddress: actor.ipAddress }));
      return { recipients };
    },

    /** Turns the QR off; students cannot sign in from a printed copy until a new one is made. */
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

    /** Token → mess, for the public sign-in page and the sign-in itself. Only an active QR of a non-suspended mess resolves. */
    async resolve(token: string): Promise<{ messId: string; messName: string; qrId: string; autoApprove: boolean; createdById: string }> {
      if (!KITCHEN_QR.tokenPattern.test(token)) throw qrNotFound();
      const row = await prisma.messKitchenQr.findFirst({
        where: { token, revokedAt: null, mess: { status: "ACTIVE" } },
        select: { id: true, autoApprove: true, createdById: true, mess: { select: { id: true, name: true } } },
      });
      if (!row) throw qrNotFound();
      return { messId: row.mess.id, messName: row.mess.name, qrId: row.id, autoApprove: row.autoApprove, createdById: row.createdById };
    },

    /** Whether new students who register through the active QR are enrolled at once. Audited. */
    async setSettings(tenant: TenantContext, input: KitchenQrSettings, actor: Actor): Promise<KitchenQrView> {
      await prisma.$transaction(async (tx) => {
        const row = await tx.messKitchenQr.findFirst({ where: { messId: tenant.messId, revokedAt: null }, select: { id: true, autoApprove: true } });
        if (!row) throw AppError.conflict("KITCHEN_QR_MISSING", "Create the Kitchen QR first");
        if (row.autoApprove === input.autoApprove) return;
        await tx.messKitchenQr.update({ where: { id: row.id }, data: { autoApprove: input.autoApprove } });
        await recordAudit(tx, { action: "kitchen_qr.settings_changed", actorUserId: actor.userId, messId: tenant.messId, targetType: "mess", targetId: tenant.messId, metadata: { qrId: row.id, autoApprove: input.autoApprove }, ipAddress: actor.ipAddress });
      });
      return view(tenant.messId);
    },

    /** What the page behind a scanned QR may show before anyone has signed in: the mess's name, and whether codes can be sent at all. */
    async publicInfo(token: string, otpAvailable: boolean): Promise<PublicKitchenQrResponse> {
      const mess = await this.resolve(token);
      return { messName: mess.messName, otpAvailable };
    },
  };
}

export type KitchenQrService = ReturnType<typeof createKitchenQrService>;
