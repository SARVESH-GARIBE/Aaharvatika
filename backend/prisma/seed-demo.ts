/**
 * Seeds ONLY the demo tenant (see src/modules/demo). Run by hand, with the same guard as the development seed:
 *   ALLOW_SEED=true npm run db:seed:demo -w @aaharvatika/backend     (needs DEMO_ACCOUNT_PASSWORD in backend/.env)
 * Re-run it to publish the coming week's menus again.
 */
import { createPrismaClient } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createLogger } from "../src/config/logger.js";
import { DEFAULT_SCRYPT_PARAMS } from "../src/modules/auth/password.js";
import { seedDemoTenant } from "../src/modules/demo/demo-seed.js";
import { seedRefusalReason } from "./seed-guard.js";

const env = loadEnv();
const refusal = seedRefusalReason({ nodeEnv: env.NODE_ENV, databaseUrl: env.DATABASE_URL, allowSeed: process.env["ALLOW_SEED"] });
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
if (!env.DEMO_ACCOUNT_PASSWORD) {
  console.error("Set DEMO_ACCOUNT_PASSWORD (at least 10 characters) before seeding the demo.");
  process.exit(1);
}
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });
try {
  await seedDemoTenant(prisma, { password: env.DEMO_ACCOUNT_PASSWORD, passwordHashing: DEFAULT_SCRYPT_PARAMS });
  console.log("Demo mess ready.");
} finally {
  await prisma.$disconnect();
}
