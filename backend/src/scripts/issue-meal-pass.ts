/**
 * DEVELOPMENT ONLY: issue a meal pass by hand, to try the kitchen scan before WhatsApp delivery exists (milestone W2).
 * Refused when NODE_ENV is "production". Applies every issuing rule (eligibility, published, not closed,
 * window not over) and revokes the student's previous pass for that meal, exactly like the real flow.
 *
 *   npm run meal:pass -w @aaharvatika/backend -- <messId> <studentMemberId> <YYYY-MM-DD> <mealTypeId>
 *
 * Prints the token ONCE (it is not stored). Treat it like a password: it can be used to collect the meal.
 */
import { isRealCalendarDate } from "@aaharvatika/shared";
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { createMealsService, PassRefusedError } from "../modules/meals/meals.service.js";

if (process.env["NODE_ENV"] === "production") {
  console.error("meal:pass is a development tool and refuses to run in production.");
  process.exit(1);
}

const [messId, memberId, date, mealTypeId] = process.argv.slice(2);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!messId || !UUID.test(messId) || !memberId || !UUID.test(memberId) || !date || !isRealCalendarDate(date) || !mealTypeId || !UUID.test(mealTypeId)) {
  console.error("Usage: meal:pass <messId> <studentMemberId> <YYYY-MM-DD> <mealTypeId>");
  process.exit(1);
}

const env = loadEnv();
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });

try {
  const pass = await createMealsService(prisma).issuePass({ messId, memberId, date, mealTypeId, channel: "DEV" });
  console.log(`Pass ${pass.passId} for ${pass.date} (valid ${pass.validFrom.toISOString()} – ${pass.validUntil.toISOString()}; replaced ${pass.replaced})`);
  console.log(`Token (shown once): ${pass.token}`);
} catch (err) {
  if (err instanceof PassRefusedError) {
    console.error(`Refused: ${err.refusal}`);
    process.exitCode = 1;
  } else throw err;
} finally {
  await prisma.$disconnect();
}
