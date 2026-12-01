/**
 * Operator command: approve, suspend or re-open a mess.
 *
 *   npm run mess:status -w @aaharvatika/backend -- <messId> <PENDING|ACTIVE|SUSPENDED>
 *   node dist/scripts/set-mess-status.js <messId> <status>        (after a build)
 */
import { createPrismaClient } from "../config/database.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import { MESS_STATUSES, setMessStatus } from "../modules/mess/mess-status.js";

const [messId, status] = process.argv.slice(2);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wanted = MESS_STATUSES.find((s) => s === status);

if (!messId || !UUID.test(messId) || !wanted) {
  console.error(`Usage: mess:status <messId> <${MESS_STATUSES.join("|")}>`);
  process.exit(1);
}

const env = loadEnv();
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger: createLogger({ level: "warn" }) });

try {
  const result = await setMessStatus(prisma, messId, wanted);
  if (!result) {
    console.error(`No mess with id ${messId}`);
    process.exitCode = 1;
  } else {
    console.log(`Mess ${messId}: ${result.previous} -> ${wanted}`);
  }
} finally {
  await prisma.$disconnect();
}
