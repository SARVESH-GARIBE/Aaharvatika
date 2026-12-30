import type { PrismaClient } from "../../config/database.js";
import { purgeExpiredDashboardLinks } from "./dashboard-link.js";

const DAY = 24 * 60 * 60_000;
/** A code is useless the moment it expires; it is kept this long only so a "my code did not work" report can be looked into. */
export const SIGN_IN_CODE_RETENTION_DAYS = 1;

/**
 * Housekeeping: one-time sign-in codes (the WhatsApp LOGIN code and the Kitchen QR code) that expired more than a day
 * ago, and the Kitchen QR registration proofs that went with them. Nothing live is touched: both kinds are dead after
 * their expiry, so this only keeps hashes of dead credentials from piling up. Returns how many rows went.
 */
export async function purgeExpiredSignInCodes(prisma: PrismaClient, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - SIGN_IN_CODE_RETENTION_DAYS * DAY);
  const [login, access, links] = await Promise.all([
    prisma.studentLoginCode.deleteMany({ where: { expiresAt: { lt: before } } }),
    prisma.studentAccessOtp.deleteMany({ where: { expiresAt: { lt: before } } }),
    purgeExpiredDashboardLinks(prisma, now),
  ]);
  return login.count + access.count + links;
}
