import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { findSoleMesswala } from "../../src/modules/whatsapp/operator-connect.js";
import { buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";
import { TEST_TOKEN_KEYS } from "../helpers/whatsapp-connection.js";

/** The operator command that attaches a number to a mess (scripts/whatsapp-connect-number.ts). */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

const emailOf = async (userId: string) => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email!;

describe("finding the messwala to attach a number to", () => {
  it("finds the one active messwala of one active mess, whatever the case of the email", async () => {
    const email = await emailOf(w.boss.id);
    expect(await findSoleMesswala(prisma, email.toUpperCase())).toMatchObject({ messId: w.messA, userId: w.boss.id });
  });

  it("finds nobody for kitchen staff, an unknown email, an inactive mess or a disabled account", async () => {
    expect(await findSoleMesswala(prisma, await emailOf(w.kitchen.id))).toBeNull();
    expect(await findSoleMesswala(prisma, "nobody@example.com")).toBeNull();
    const email = await emailOf(w.boss.id);
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    expect(await findSoleMesswala(prisma, email)).toBeNull();
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "ACTIVE" } });
    await prisma.user.update({ where: { id: w.boss.id }, data: { status: "DISABLED" } });
    expect(await findSoleMesswala(prisma, email)).toBeNull();
  });

  it("the real script gets past its database lookup", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "src/scripts/whatsapp-connect-number.ts", "nobody@example.com", "1111111", "2222222"], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      encoding: "utf8",
      timeout: 60_000,
      // Minimal environment, the local test database, and a lookup that matches nobody: it stops before calling Meta.
      env: {
        PATH: process.env["PATH"] ?? "",
        DATABASE_URL: getTestDatabaseUrl(),
        WHATSAPP_PROVIDER: "meta",
        WHATSAPP_APP_SECRET: "test-app-secret-0123456789abcdef",
        WHATSAPP_WEBHOOK_VERIFY_TOKEN: "script-test-verify-token-01",
        WHATSAPP_TOKEN_KEYS: TEST_TOKEN_KEYS,
        WHATSAPP_CONNECT_TOKEN: "not-a-real-token",
      },
    });
    const output = run.stdout + run.stderr;
    expect(output).toContain("That email must be the messwala of exactly one active mess");
    expect(output).not.toContain("Invalid `prisma");
    expect(run.status).toBe(1);
  });
});
