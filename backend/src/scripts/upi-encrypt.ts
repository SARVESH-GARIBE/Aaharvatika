/**
 * Encrypts stored UPI IDs (and re-encrypts them after adding a new key). Prints counts and account ids, never UPI IDs.
 *
 *   npm run upi:encrypt                        show what is stored; changes nothing
 *   npm run upi:encrypt -- --encrypt           step 1: encrypt and verify; plaintext values are kept
 *   npm run upi:encrypt -- --clear-plaintext   step 2: remove plaintext values that decrypt to the same ID
 *
 * It uses DATABASE_URL and UPI_ENCRYPTION_KEYS, and prints which database it is about to use.
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { clearVerifiedPlaintext, encryptStored, upiStorageStatus } from "../modules/upi/upi-backfill.js";
import { createUpiCipher } from "../modules/upi/upi-cipher.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args[0] !== undefined && !["--encrypt", "--clear-plaintext"].includes(args[0]))) {
  console.error("Usage: upi:encrypt [--encrypt | --clear-plaintext]");
  process.exit(2);
}
const env = loadEnv();
const target = new URL(env.DATABASE_URL);
console.log(`Database: ${target.pathname.slice(1)} on ${target.host}`);
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });
try {
  if (args[0]) {
    if (!env.UPI_ENCRYPTION_KEYS) {
      console.error("UPI_ENCRYPTION_KEYS is not set. Nothing was changed.");
      process.exitCode = 1;
    } else {
      const cipher = createUpiCipher(env.UPI_ENCRYPTION_KEYS);
      const result = args[0] === "--encrypt" ? await encryptStored(prisma, cipher) : await clearVerifiedPlaintext(prisma, cipher);
      console.log(`${args[0] === "--encrypt" ? "Encrypted and verified" : "Plaintext removed after verification"}: ${result.done}`);
      for (const f of result.failures) console.error(`  left unchanged: account ${f.accountId} (${f.reason})`);
      if (result.failures.length) process.exitCode = 1;
    }
  }
  const s = await upiStorageStatus(prisma);
  console.log(`Stored now: ${s.encrypted} encrypted, ${s.encryptedWithPlaintext} encrypted but plaintext not yet cleared, ${s.plaintextOnly} plaintext only. By key version: ${JSON.stringify(s.byKeyVersion)}`);
} finally {
  await prisma.$disconnect();
}
