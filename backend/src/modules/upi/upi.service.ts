/**
 * Direct UPI payment from a student to their messwala. A mess may have several UPI accounts; exactly one is primary,
 * and a QR code is built on each request from the PRIMARY account's UPI ID and
 * the student's current ledger balance. This module never writes a payment or a ledger entry: a UPI app gives us no
 * confirmation, so the messwala records the payment as usual once it is in their account.
 *
 * The UPI ID is stored encrypted (upi-cipher.ts). It is decrypted only to build a QR code and its masked label, never
 * to write, compare or audit anything, and it appears in no log line, error or audit record.
 */
import { createHash, randomBytes } from "node:crypto";
import { MAX_UPI_ACCOUNTS, type CreateBillLinkResponse, type StudentBillResponse, type UpiSettingsResponse } from "@aaharvatika/shared";
import type { Logger } from "pino";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { LedgerService } from "../billing/ledger.service.js";
import { qrMatrix } from "../meals/manual-pass.service.js";
import type { Actor } from "../mess/mess.service.js";
import { maskUpiId, UpiDecryptionError, type EncryptedUpiId, type UpiCipher } from "./upi-cipher.js";

const LINK_TTL_MS = 30 * 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const LINK_INVALID = () => AppError.notFound("This bill link is not valid any more. Ask your mess for a new one");

/** Text for a UPI parameter: what every app displays safely, and short. */
const plain = (text: string, max: number) => text.replace(/[^\p{L}\p{M}\p{N} .-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

export function upiUri(input: { upiId: string; payee: string; amountPaise?: number; note?: string }): string {
  const params: [string, string][] = [["pa", input.upiId], ["pn", plain(input.payee, 50)]];
  if (input.amountPaise !== undefined) params.push(["am", `${Math.trunc(input.amountPaise / 100)}.${String(input.amountPaise % 100).padStart(2, "0")}`]);
  params.push(["cu", "INR"]);
  if (input.note) params.push(["tn", plain(input.note, 60)]);
  // %20 for spaces (URLSearchParams would write "+", which some UPI apps show literally).
  return `upi://pay?${params.map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%40/g, "@")}`).join("&")}`;
}

const NOT_CONFIGURED = () => new AppError(503, "UPI_NOT_CONFIGURED", "UPI payments are not set up on this server yet");

const ACCOUNT_NOT_FOUND = () => AppError.notFound("UPI account not found");

type Tx = Prisma.TransactionClient;
const valueSelect = { id: true, isPrimary: true, upiId: true, ciphertext: true, nonce: true, authTag: true, keyVersion: true } as const;
type ValueRow = Prisma.MessUpiAccountGetPayload<{ select: typeof valueSelect }>;

export function createUpiService(prisma: PrismaClient, ledger: Pick<LedgerService, "getAccount">, deps: { cipher: UpiCipher | null; logger: Logger }) {
  const { cipher, logger } = deps;

  /** The UPI ID in a stored row, or null if it cannot be decrypted. */
  function valueOf(messId: string, row: ValueRow): string | null {
    if (row.ciphertext && row.nonce && row.authTag && row.keyVersion !== null) {
      if (!cipher) throw NOT_CONFIGURED();
      try {
        return cipher.decrypt(messId, { ciphertext: row.ciphertext, nonce: row.nonce, authTag: row.authTag, keyVersion: row.keyVersion } as EncryptedUpiId);
      } catch (err) {
        if (!(err instanceof UpiDecryptionError)) throw err;
        logger.error({ messId, accountId: row.id, keyVersion: row.keyVersion, reason: err.reason }, "A stored UPI ID could not be decrypted");
        return null;
      }
    }
    // A row from before encryption that the backfill has not reached yet.
    return row.upiId;
  }

  /** The primary account's UPI ID. If it cannot be read there is NO QR code: another account is never used instead. */
  async function primaryUpiId(messId: string): Promise<string | null> {
    const row = await prisma.messUpiAccount.findFirst({ where: { messId, isPrimary: true }, select: valueSelect });
    return row ? valueOf(messId, row) : null;
  }

  async function settings(tenant: TenantContext): Promise<UpiSettingsResponse> {
    const { messId } = tenant;
    const rows = await prisma.messUpiAccount.findMany({ where: { messId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: valueSelect });
    let payment: UpiSettingsResponse["payment"] = null;
    const accounts = [];
    for (const row of rows) {
      const upiId = valueOf(messId, row);
      accounts.push({ id: row.id, upiId: upiId === null ? null : maskUpiId(upiId), primary: row.isPrimary });
      if (row.isPrimary && upiId !== null) {
        const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { name: true } });
        payment = { upiId: maskUpiId(upiId), qr: qrMatrix(upiUri({ upiId, payee: mess.name })) };
      }
    }
    return { accounts, payment };
  }

  /** One change to a mess's accounts at a time, with its audit entry in the same transaction. Never audits a UPI ID. */
  async function change(tenant: TenantContext, actor: Actor, work: (tx: Tx) => Promise<{ change: string; accountId: string } | null>): Promise<UpiSettingsResponse> {
    const { messId } = tenant;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`upi-accounts:${messId}`}, 0))`;
      const done = await work(tx);
      if (done) await recordAudit(tx, { action: "mess.upi_id_changed", actorUserId: actor.userId, messId, targetType: "mess", targetId: messId, metadata: done, ipAddress: actor.ipAddress });
    });
    return settings(tenant);
  }

  const encrypt = (messId: string, upiId: string) => {
    if (!cipher) throw NOT_CONFIGURED();
    return cipher.encrypt(messId, upiId);
  };
  async function accountOf(tx: Tx, messId: string, id: string): Promise<ValueRow> {
    const row = UUID.test(id) ? await tx.messUpiAccount.findFirst({ where: { id, messId }, select: valueSelect }) : null;
    if (!row) throw ACCOUNT_NOT_FOUND();
    return row;
  }

  /** The student's account, after the checks every bill operation shares. */
  async function billableAccount(tenant: TenantContext, memberId: string) {
    if (!UUID.test(memberId)) throw AppError.notFound("Student not found");
    const found = await ledger.getAccount(tenant, memberId); // 404 unless a student of THIS mess
    if (found.account.memberStatus === "WRONG_NUMBER") throw new AppError(409, "MEMBER_WRONG_NUMBER", "This membership has a wrong phone number");
    return found;
  }

  async function bill(tenant: TenantContext, memberId: string): Promise<StudentBillResponse> {
    const { account, duePaise, payments } = await billableAccount(tenant, memberId);
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { name: true } });
    const upiId = duePaise > 0 ? await primaryUpiId(tenant.messId) : null;
    let payment: StudentBillResponse["payment"] = null;
    if (upiId !== null) {
      const uri = upiUri({ upiId, payee: mess.name, amountPaise: duePaise, note: `Mess bill ${account.studentName}` });
      payment = { upiId: maskUpiId(upiId), uri, qr: qrMatrix(uri) };
    }
    const recentPayments = payments.slice(0, 10).map((p) => ({ receivedOn: p.receivedOn, amountPaise: p.amountPaise, method: p.method, reversed: p.reversed }));
    return { messName: mess.name, studentName: account.studentName, duePaise, recentPayments, payment };
  }

  return {
    settings,
    bill,

    /** Adds a UPI account. A mess's first account is its primary; later ones are not until chosen. */
    addAccount(tenant: TenantContext, upiId: string, actor: Actor): Promise<UpiSettingsResponse> {
      const { messId } = tenant;
      const encrypted = encrypt(messId, upiId);
      return change(tenant, actor, async (tx) => {
        const count = await tx.messUpiAccount.count({ where: { messId } });
        if (count >= MAX_UPI_ACCOUNTS) throw AppError.conflict("UPI_ACCOUNT_LIMIT", `A mess can have at most ${MAX_UPI_ACCOUNTS} UPI IDs`);
        const { id } = await tx.messUpiAccount.create({ data: { messId, isPrimary: count === 0, ...encrypted }, select: { id: true } });
        return { change: "added", accountId: id };
      });
    },

    /** Replaces one account's UPI ID. Whether it is primary does not change. */
    editAccount(tenant: TenantContext, id: string, upiId: string, actor: Actor): Promise<UpiSettingsResponse> {
      const { messId } = tenant;
      const encrypted = encrypt(messId, upiId);
      return change(tenant, actor, async (tx) => {
        await accountOf(tx, messId, id);
        await tx.messUpiAccount.update({ where: { id }, data: { ...encrypted, upiId: null } });
        return { change: "edited", accountId: id };
      });
    },

    setPrimary(tenant: TenantContext, id: string, actor: Actor): Promise<UpiSettingsResponse> {
      const { messId } = tenant;
      return change(tenant, actor, async (tx) => {
        const row = await accountOf(tx, messId, id);
        if (row.isPrimary) return null;
        if (valueOf(messId, row) === null) throw AppError.conflict("UPI_ACCOUNT_UNREADABLE", "This UPI ID cannot be read. Enter it again before making it primary");
        // In this order: the database allows only one primary at any moment.
        await tx.messUpiAccount.updateMany({ where: { messId, isPrimary: true }, data: { isPrimary: false } });
        await tx.messUpiAccount.update({ where: { id }, data: { isPrimary: true } });
        return { change: "primary_changed", accountId: id };
      });
    },

    /** Removes one account. The primary can go only when it is the last: which ID gets paid is never changed implicitly. */
    removeAccount(tenant: TenantContext, id: string, actor: Actor): Promise<UpiSettingsResponse> {
      const { messId } = tenant;
      return change(tenant, actor, async (tx) => {
        const row = await accountOf(tx, messId, id);
        if (row.isPrimary && (await tx.messUpiAccount.count({ where: { messId } })) > 1) throw AppError.conflict("UPI_PRIMARY_IN_USE", "Choose another primary UPI ID before removing this one");
        await tx.messUpiAccount.delete({ where: { id } });
        return { change: "removed", accountId: id };
      });
    },

    /** A new link to one student's bill. Any earlier link for that student stops working. */
    async createLink(tenant: TenantContext, memberId: string, actor: Actor): Promise<CreateBillLinkResponse> {
      await billableAccount(tenant, memberId); // a student of this mess, not a wrong number
      const token = randomBytes(32).toString("base64url");
      const data = { tokenHash: hashToken(token), expiresAt: new Date(Date.now() + LINK_TTL_MS), createdBy: actor.userId };
      await prisma.studentBillLink.upsert({
        where: { messId_memberId: { messId: tenant.messId, memberId } },
        create: { messId: tenant.messId, memberId, ...data },
        update: data,
      });
      return { token, expiresAt: data.expiresAt.toISOString() };
    },

    /** The signed-in student's own bill (the caller has proved which membership is theirs). */
    async studentBill(messId: string, memberId: string): Promise<StudentBillResponse> {
      return bill({ messId, membershipId: memberId, role: "STUDENT", permissions: [] }, memberId);
    },

    /** PUBLIC, by link token: that student's bill as it stands now. */
    async publicBill(token: string): Promise<StudentBillResponse> {
      const link = await prisma.studentBillLink.findUnique({
        where: { tokenHash: hashToken(token) },
        select: { messId: true, memberId: true, expiresAt: true, mess: { select: { status: true } }, member: { select: { wrongNumberAt: true } } },
      });
      if (!link || link.expiresAt <= new Date() || link.mess.status === "SUSPENDED" || link.member.wrongNumberAt) throw LINK_INVALID();
      try {
        return await bill({ messId: link.messId, membershipId: "bill-link", role: "STUDENT", permissions: [] }, link.memberId);
      } catch (err) {
        // A server without its key is not the student's problem to read about.
        if (err instanceof AppError && err.code === "UPI_NOT_CONFIGURED") logger.error("UPI_ENCRYPTION_KEYS is not set: bill links cannot show a QR code");
        throw err;
      }
    },
  };
}

export type UpiService = ReturnType<typeof createUpiService>;
