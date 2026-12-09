/**
 * Settles late meal events (collections and voids dated in a closed billing month) now, instead of waiting for the
 * backend's 60-second sweep. Safe to run at any time and in parallel with the backend: every account is processed
 * in its own transaction under its account lock (a busy account is skipped and picked up later).
 *
 *   npm run billing:outbox -w @aaharvatika/backend                    due events, every mess
 *   npm run billing:outbox -w @aaharvatika/backend -- --retry         make every waiting event (FAILED included) due now, then run
 *   npm run billing:outbox -w @aaharvatika/backend -- --mess <messId> one mess only
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { createOutboxWorker } from "../modules/billing/outbox.js";

const args = process.argv.slice(2);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const messAt = args.indexOf("--mess");
const messId = messAt >= 0 ? args[messAt + 1] : undefined;
if ((messAt >= 0 && (!messId || !UUID.test(messId))) || args.some((a, i) => a !== "--retry" && a !== "--mess" && i !== messAt + 1)) {
  console.error("Usage: billing:outbox [--retry] [--mess <messId>]");
  process.exit(1);
}

const env = loadEnv();
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });
try {
  const worker = createOutboxWorker(prisma);
  const result = args.includes("--retry") ? await worker.retry(messId ?? null, null) : { reset: 0, ...(await worker.run(messId ? { messId } : {})) };
  console.log(`Made ${result.reset} event(s) due again; processed ${result.processed}; ${result.failed} account(s) failed (recorded for retry); ${result.skipped} busy account(s) skipped.`);
  if (result.failed > 0) process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
