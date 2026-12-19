/**
 * Moves stored UPI IDs to encrypted form, and re-encrypts them after a key rotation. Two separate steps, each safe to
 * repeat: `encryptStored` never removes a plaintext value, and `clearVerifiedPlaintext` removes one only after
 * decrypting the stored ciphertext and finding it identical. Every account is its own transaction. Results carry
 * account ids, never UPI IDs.
 */
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { UpiDecryptionError, type EncryptedUpiId, type UpiCipher } from "./upi-cipher.js";

export interface UpiStorageStatus {
  plaintextOnly: number;
  encryptedWithPlaintext: number;
  encrypted: number;
  byKeyVersion: Record<number, number>;
}
export interface UpiBackfillResult {
  done: number;
  failures: { accountId: string; reason: string }[];
}

export async function upiStorageStatus(prisma: PrismaClient): Promise<UpiStorageStatus> {
  const [plaintextOnly, encryptedWithPlaintext, encrypted, versions] = await Promise.all([
    prisma.messUpiAccount.count({ where: { ciphertext: null } }),
    prisma.messUpiAccount.count({ where: { ciphertext: { not: null }, upiId: { not: null } } }),
    prisma.messUpiAccount.count({ where: { ciphertext: { not: null }, upiId: null } }),
    prisma.messUpiAccount.groupBy({ by: ["keyVersion"], where: { keyVersion: { not: null } }, _count: { _all: true } }),
  ]);
  return { plaintextOnly, encryptedWithPlaintext, encrypted, byKeyVersion: Object.fromEntries(versions.map((v) => [v.keyVersion, v._count._all])) };
}

type Row = { messId: string; upiId: string | null; ciphertext: Uint8Array | null; nonce: Uint8Array | null; authTag: Uint8Array | null; keyVersion: number | null };
const stored = (row: Row): EncryptedUpiId | null =>
  row.ciphertext && row.nonce && row.authTag && row.keyVersion !== null
    ? ({ ciphertext: row.ciphertext, nonce: row.nonce, authTag: row.authTag, keyVersion: row.keyVersion } as EncryptedUpiId)
    : null;

class Refused extends Error {}
const reasonOf = (err: unknown) => (err instanceof UpiDecryptionError ? err.reason : err instanceof Refused ? err.message : "DATABASE_ERROR");

async function eachRow(prisma: PrismaClient, ids: string[], work: (tx: Prisma.TransactionClient, row: Row & { id: string }) => Promise<boolean>): Promise<UpiBackfillResult> {
  const result: UpiBackfillResult = { done: 0, failures: [] };
  for (const id of ids) {
    try {
      const changed = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM mess_upi_accounts WHERE id = ${id}::uuid FOR UPDATE`;
        const row = await tx.messUpiAccount.findUnique({ where: { id } });
        return row ? work(tx, row) : false;
      });
      if (changed) result.done += 1;
    } catch (err) {
      result.failures.push({ accountId: id, reason: reasonOf(err) });
    }
  }
  return result;
}

/** Encrypts plaintext-only rows and re-encrypts rows on an older key. Each is read back and decrypted before commit. */
export async function encryptStored(prisma: PrismaClient, cipher: UpiCipher): Promise<UpiBackfillResult> {
  const rows = await prisma.messUpiAccount.findMany({ where: { OR: [{ ciphertext: null }, { keyVersion: { not: cipher.currentVersion } }] }, select: { id: true } });
  return eachRow(prisma, rows.map((r) => r.id), async (tx, row) => {
    const { id, messId } = row;
    const existing = stored(row);
    if (existing?.keyVersion === cipher.currentVersion) return false;
    const value = existing ? cipher.decrypt(messId, existing) : row.upiId;
    if (!value) throw new Refused("NO_VALUE");
    await tx.messUpiAccount.update({ where: { id }, data: cipher.encrypt(messId, value) });
    const written = stored(await tx.messUpiAccount.findUniqueOrThrow({ where: { id } }));
    if (!written || cipher.decrypt(messId, written) !== value) throw new Refused("READ_BACK_MISMATCH"); // rolls the row back
    return true;
  });
}

/** Removes plaintext values whose stored ciphertext decrypts to exactly the same UPI ID. Anything else is left alone. */
export async function clearVerifiedPlaintext(prisma: PrismaClient, cipher: UpiCipher): Promise<UpiBackfillResult> {
  const rows = await prisma.messUpiAccount.findMany({ where: { upiId: { not: null } }, select: { id: true } });
  return eachRow(prisma, rows.map((r) => r.id), async (tx, row) => {
    const { id, messId } = row;
    if (row.upiId === null) return false;
    const existing = stored(row);
    if (!existing) throw new Refused("NOT_ENCRYPTED_YET");
    if (cipher.decrypt(messId, existing) !== row.upiId) throw new Refused("DOES_NOT_MATCH_PLAINTEXT");
    await tx.messUpiAccount.update({ where: { id }, data: { upiId: null } });
    return true;
  });
}
