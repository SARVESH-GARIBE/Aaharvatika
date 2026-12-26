/**
 * Operator commands for the monthly AaharVatika fee. There is no admin role in the app: this is how it is run.
 *
 *   npm run platform:billing -w @aaharvatika/backend -- generate [YYYY-MM]    issue invoices for a finished month (default: last month)
 *   npm run platform:billing -w @aaharvatika/backend -- report [YYYY-MM]      every mess's invoices (default: all months)
 *
 * `generate` is safe to repeat: a mess and month can have only one invoice. It uses DATABASE_URL from the environment.
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { createPlatformBillingService } from "../modules/platform-billing/platform-billing.service.js";

const [command, monthArg] = process.argv.slice(2);
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};
if ((command !== "generate" && command !== "report") || (monthArg && !MONTH.test(monthArg))) {
  console.error("Usage: platform:billing <generate|report> [YYYY-MM]");
  process.exit(1);
}

const env = loadEnv();
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });
const rupees = (paise: number) => `₹${(paise / 100).toFixed(2)}`;

try {
  const service = createPlatformBillingService(prisma);
  if (command === "generate") {
    const month = monthArg ?? lastMonth();
    const results = await service.generate(month);
    for (const r of results.filter((x) => x.outcome === "ISSUED" || x.outcome === "EXISTS")) console.log(`${r.messId}  ${r.outcome}  ${r.billableStudents} students  ${rupees(r.amountPaise)}`);
    const count = (o: string) => results.filter((r) => r.outcome === o).length;
    console.log(`${month}: issued ${count("ISSUED")}, already issued ${count("EXISTS")}, no billable students ${count("NO_STUDENTS")}, month not over ${count("MONTH_NOT_OVER")}`);
  } else {
    const rows = await service.report(monthArg);
    for (const r of rows) console.log(`${r.month}  ${r.messName}  ${r.billableStudents} students  ${rupees(r.amountPaise)}  ${r.status}${r.needsReview ? `  NEEDS REVIEW x${r.needsReview}` : ""}  ${r.messId}`);
    const total = (s: string) => rows.filter((r) => r.status === s).reduce((n, r) => n + r.amountPaise, 0);
    console.log(`${rows.length} invoices. Due ${rupees(total("DUE"))}, paid ${rupees(total("PAID"))}`);
  }
} finally {
  await prisma.$disconnect();
}
