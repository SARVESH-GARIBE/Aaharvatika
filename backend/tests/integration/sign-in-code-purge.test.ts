import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { purgeExpiredSignInCodes } from "../../src/modules/student-login/purge.js";
import { issueStudentLoginCode } from "../../src/modules/student-login/student-login-code.js";
import { buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

const DAY = 24 * 60 * 60_000;
const hex = (c: string) => c.repeat(64);

describe("expired sign-in codes are cleaned up", () => {
  it("removes codes that expired over a day ago, and leaves live and recently expired ones", async () => {
    const userId = (await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi }, select: { userId: true } })).userId;
    const live = await issueStudentLoginCode(prisma, userId); // expires in 10 minutes
    expect(live).toMatch(/^\d{6}$/);
    const t = new Date();
    await prisma.studentLoginCode.create({ data: { userId, codeHash: hex("a"), expiresAt: new Date(t.getTime() - 2 * DAY) } });
    await prisma.studentLoginCode.create({ data: { userId, codeHash: hex("b"), expiresAt: new Date(t.getTime() - 60_000) } });
    await prisma.studentAccessOtp.create({ data: { messId: w.messA, phoneHash: hex("c"), codeHash: hex("d"), expiresAt: new Date(t.getTime() - 3 * DAY) } });
    await prisma.studentAccessOtp.create({ data: { messId: w.messA, phoneHash: hex("e"), codeHash: hex("f"), expiresAt: new Date(t.getTime() + 600_000) } });

    expect(await purgeExpiredSignInCodes(prisma, t)).toBe(2);
    expect(await prisma.studentLoginCode.count({ where: { userId } })).toBe(2); // the live one and the one that expired a minute ago
    expect(await prisma.studentAccessOtp.count()).toBe(1);
    // Running it again finds nothing more.
    expect(await purgeExpiredSignInCodes(prisma, t)).toBe(0);
  });
});
