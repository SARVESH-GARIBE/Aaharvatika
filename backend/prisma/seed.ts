/**
 * Development seed: demo staff accounts and two messes, so the Messwala Panel can be
 * developed against realistic data.
 *
 *   ALLOW_SEED=true npm run db:seed -w @aaharvatika/backend    (needs SEED_USER_PASSWORD in backend/.env)
 *
 * Safety:
 *  - refuses NODE_ENV=production always; otherwise needs ALLOW_SEED=true AND a database
 *    named exactly "aaharvatika" or ending in "_dev" (see seed-guard.ts);
 *  - contains no password: every demo account uses SEED_USER_PASSWORD;
 *  - idempotent: running it again updates the same records instead of duplicating them.
 *
 * Dashboard accounts (all *@aaharvatika.test — a reserved TLD that can never receive email):
 *   messwala@    MESSWALA of "Annapurna Mess" and of "Bhojan Mess" (to try the mess switcher)
 *   messwala2@   MESSWALA of "Bhojan Mess"
 *   kitchen@     KITCHEN_STAFF of "Annapurna Mess"
 * Students (WhatsApp identities, NO password; +1 202 555 01xx is reserved for fiction):
 *   +12025550101    STUDENT of both messes (one identity, multiple messes)
 *   +12025550102    STUDENT of "Annapurna Mess"
 */
import { createPrismaClient } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { createLogger } from "../src/config/logger.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { DEFAULT_MEAL_TYPES } from "../src/modules/menus/default-meal-types.js";
import type { MessRole } from "../src/generated/prisma/client.js";
import { seedRefusalReason } from "./seed-guard.js";

const env = loadEnv();
const refusal = seedRefusalReason({
  nodeEnv: env.NODE_ENV,
  databaseUrl: env.DATABASE_URL,
  allowSeed: process.env["ALLOW_SEED"], // read here only: the running app has no use for it
});
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
const databaseName = new URL(env.DATABASE_URL).pathname.replace(/^\//, "");

const password = process.env["SEED_USER_PASSWORD"];
if (!password || password.length < 10) {
  console.error("Set SEED_USER_PASSWORD (at least 10 characters) in backend/.env before seeding.");
  process.exit(1);
}

const logger = createLogger({ level: "warn" });
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger });

const USERS = [
  { key: "messwala", email: "messwala@aaharvatika.test", name: "Demo Messwala" },
  { key: "messwala2", email: "messwala2@aaharvatika.test", name: "Demo Messwala Two" },
  { key: "kitchen", email: "kitchen@aaharvatika.test", name: "Demo Kitchen Staff" },
] as const;

const STUDENTS = [
  { key: "student1", phone: "+12025550101", name: "Demo Student One" },
  { key: "student2", phone: "+12025550102", name: "Demo Student Two" },
] as const;

type Key = (typeof USERS)[number]["key"] | (typeof STUDENTS)[number]["key"];

/** The first member of each mess is its MESSWALA. */
const MESSES: { name: string; members: [Key, MessRole][] }[] = [
  {
    name: "Annapurna Mess",
    members: [["messwala", "MESSWALA"], ["kitchen", "KITCHEN_STAFF"], ["student1", "STUDENT"], ["student2", "STUDENT"]],
  },
  { name: "Bhojan Mess", members: [["messwala2", "MESSWALA"], ["messwala", "MESSWALA"], ["student1", "STUDENT"]] },
];

async function main(): Promise<void> {
  const passwordHash = await hashPassword(password!);

  await prisma.$transaction(async (tx) => {
    const ids = new Map<Key, { id: string; name: string }>();
    for (const u of USERS) {
      const user = await tx.user.upsert({
        where: { email: u.email },
        create: { email: u.email, name: u.name, passwordHash },
        update: { name: u.name, passwordHash, status: "ACTIVE" },
      });
      ids.set(u.key, { id: user.id, name: u.name });
    }
    for (const st of STUDENTS) {
      const user = await tx.user.upsert({
        where: { phone: st.phone },
        create: { phone: st.phone, name: "Student" },
        update: { status: "ACTIVE" },
      });
      ids.set(st.key, { id: user.id, name: st.name });
    }

    for (const m of MESSES) {
      const messwalaId = ids.get(m.members[0]![0])!.id;
      const existing = await tx.mess.findFirst({ where: { name: m.name, members: { some: { userId: messwalaId, role: "MESSWALA" } } } });
      // ACTIVE so that students can be enrolled and operations developed.
      const mess = existing
        ? await tx.mess.update({ where: { id: existing.id }, data: { status: "ACTIVE" } })
        : await tx.mess.create({ data: { name: m.name, status: "ACTIVE" } });

      // Breakfast, Lunch and Dinner (no service times: a messwala sets those). Idempotent; never overwrites.
      for (const t of DEFAULT_MEAL_TYPES) {
        await tx.mealType.upsert({
          where: { messId_defaultKey: { messId: mess.id, defaultKey: t.defaultKey } },
          create: { messId: mess.id, ...t },
          update: {},
        });
      }

      for (const [key, role] of m.members) {
        const { id: userId, name } = ids.get(key)!;
        const displayName = role === "STUDENT" ? name : null;
        const current = await tx.messMember.findFirst({
          where: { messId: mess.id, userId, wrongNumberAt: null },
          select: { id: true },
        });
        if (current) {
          await tx.messMember.update({ where: { id: current.id }, data: { role, displayName, deactivatedAt: null } });
        } else {
          await tx.messMember.create({ data: { messId: mess.id, userId, role, displayName } });
        }
      }
    }
  });

  console.log(`Seeded ${USERS.length} dashboard users, ${STUDENTS.length} students and ${MESSES.length} messes into "${databaseName}".`);
  for (const u of USERS) console.log(`  ${u.email}`);
  for (const st of STUDENTS) console.log(`  ${st.phone} (student, no password)`);
  console.log("All dashboard accounts use SEED_USER_PASSWORD.");
}

main()
  .catch((err: unknown) => {
    console.error("Seed failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
