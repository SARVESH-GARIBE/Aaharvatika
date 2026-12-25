/**
 * Creates a QR code for every active student who has none (students added before QR codes, or while the key was
 * unset). Safe to run again. Prints counts only.
 *
 *   npm run student-qr:create
 *
 * It uses DATABASE_URL and STUDENT_QR_ENCRYPTION_KEYS, and prints which database it is about to use.
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { createStudentQrCipher } from "../modules/student-qr/student-qr-cipher.js";
import { createStudentQrService } from "../modules/student-qr/student-qr.service.js";

const env = loadEnv();
const target = new URL(env.DATABASE_URL);
console.log(`Database: ${target.pathname.slice(1)} on ${target.host}`);
if (!env.STUDENT_QR_ENCRYPTION_KEYS) {
  console.error("STUDENT_QR_ENCRYPTION_KEYS is not set. Nothing was changed.");
  process.exit(1);
}
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });
try {
  const service = createStudentQrService(prisma, { cipher: createStudentQrCipher(env.STUDENT_QR_ENCRYPTION_KEYS) });
  const { created, skipped } = await service.createMissing();
  console.log(`Created ${created} QR code(s). Skipped ${skipped} student(s) of messes with no active messwala.`);
} finally {
  await prisma.$disconnect();
}
