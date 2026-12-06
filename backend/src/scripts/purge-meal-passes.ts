/**
 * Retention for meal passes (approved 2026-12-06): deletes unused passes that stopped being valid at least
 * 90 days ago. Safe to run repeatedly; meant to be scheduled once a day by the operator.
 *
 *   npm run meal:retention -w @aaharvatika/backend
 *   node dist/scripts/purge-meal-passes.js        (after a build)
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { PASS_RETENTION_DAYS, purgeExpiredPasses } from "../modules/meals/retention.js";

const env = loadEnv();
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });

try {
  const { deleted } = await purgeExpiredPasses(prisma);
  console.log(`Meal pass retention (${PASS_RETENTION_DAYS} days): ${deleted} pass(es) deleted`);
} finally {
  await prisma.$disconnect();
}
