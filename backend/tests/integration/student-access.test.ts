import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { findStudentMemberships } from "../../src/modules/students/student-identity.service.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

const prisma = createTestPrisma();
const RAVI = "+919876500001";
const BACKEND_DIR = fileURLToPath(new URL("../..", import.meta.url));

let server: Express;
let active: string, pending: string, suspended: string, userId: string;

async function mess(name: string, status: "ACTIVE" | "PENDING" | "SUSPENDED"): Promise<string> {
  return (await prisma.mess.create({ data: { name, status } })).id;
}

afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma }).app;
  active = await mess("Active Mess", "ACTIVE");
  pending = await mess("Pending Mess", "PENDING");
  suspended = await mess("Suspended Mess", "SUSPENDED");
  userId = (await prisma.user.create({ data: { phone: RAVI, name: "Ravi" } })).id;
  for (const messId of [active, pending, suspended]) {
    await prisma.messMember.create({ data: { messId, userId, role: "STUDENT", displayName: "Ravi K", whatsappConfirmedAt: new Date() } });
  }
});

describe("student access boundary (WhatsApp channel)", () => {
  it("returns the messes that are not suspended (a legacy PENDING one counts as active) where the phone is a STUDENT, with no session or password", async () => {
    const result = await findStudentMemberships(prisma, RAVI);
    expect(result).toEqual([
      { userId, membershipId: expect.any(String), messId: active, messName: "Active Mess", displayName: "Ravi K" },
      { userId, membershipId: expect.any(String), messId: pending, messName: "Pending Mess", displayName: "Ravi K" },
    ]);
  });

  it("spans several messes with one identity", async () => {
    const second = await mess("Second Mess", "ACTIVE");
    await prisma.messMember.create({ data: { messId: second, userId, role: "STUDENT", displayName: "R", whatsappConfirmedAt: new Date() } });
    expect((await findStudentMemberships(prisma, RAVI)).map((m) => m.messId)).toEqual([active, pending, second]);
  });

  it("gives no access to a membership the number holder has not confirmed", async () => {
    const other = await mess("Typo Mess", "ACTIVE");
    await prisma.messMember.create({ data: { messId: other, userId, role: "STUDENT", displayName: "Someone Else" } });
    const result = await findStudentMemberships(prisma, RAVI);
    expect(result.map((m) => m.messId)).toEqual([active, pending]);
    expect(JSON.stringify(result)).not.toContain("Someone Else");
  });

  it("gives no access through a deactivated membership, even if it was confirmed", async () => {
    await prisma.messMember.updateMany({ where: { userId, messId: { in: [active, pending] } }, data: { deactivatedAt: new Date() } });
    await expect(findStudentMemberships(prisma, RAVI)).resolves.toEqual([]);
  });

  it("ignores staff memberships of the same person", async () => {
    const other = await mess("Staff Mess", "ACTIVE");
    await prisma.messMember.create({ data: { messId: other, userId, role: "KITCHEN_STAFF" } });
    expect((await findStudentMemberships(prisma, RAVI)).map((m) => m.messId)).toEqual([active, pending]);
  });

  it("returns nothing for unknown or malformed numbers and disabled users", async () => {
    await expect(findStudentMemberships(prisma, "+919999999999")).resolves.toEqual([]);
    await expect(findStudentMemberships(prisma, "9876500001")).resolves.toEqual([]);
    await expect(findStudentMemberships(prisma, "")).resolves.toEqual([]);
    await prisma.user.update({ where: { id: userId }, data: { status: "DISABLED" } });
    await expect(findStudentMemberships(prisma, RAVI)).resolves.toEqual([]);
  });

  it("a student has no way to sign in to the dashboards", async () => {
    const res = await request(server).post("/api/v1/auth/login").send({ email: RAVI, password: "whatever-password" });
    expect(res.status).toBe(400); // the dashboard login takes an email, never a phone number
    expect(await prisma.session.count()).toBe(0);
  });

  it("dashboard registration cannot claim a student's phone number", async () => {
    const res = await request(server)
      .post("/api/v1/auth/register")
      .send({ email: "attacker@example.com", name: "A", password: "correct horse battery", phone: RAVI });
    expect(res.status).toBe(201);
    expect(res.body.memberships).toEqual([]);
    const attacker = await prisma.user.findUniqueOrThrow({ where: { email: "attacker@example.com" } });
    expect(attacker.phone).toBeNull();
    expect((await findStudentMemberships(prisma, RAVI))[0]?.userId).toBe(userId);
  });
});

describe("mess:status operator command", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", "src/scripts/set-mess-status.ts", ...args], {
      cwd: BACKEND_DIR,
      env: { PATH: process.env["PATH"] ?? "", DATABASE_URL: getTestDatabaseUrl() },
      encoding: "utf8",
    });

  it("approves a pending mess", async () => {
    const result = run(pending, "ACTIVE");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("PENDING -> ACTIVE");
    expect((await prisma.mess.findUniqueOrThrow({ where: { id: pending } })).status).toBe("ACTIVE");
  });

  it("rejects bad arguments and unknown messes with exit code 1", () => {
    expect(run().status).toBe(1);
    expect(run(pending, "APPROVED").status).toBe(1);
    expect(run("not-a-uuid", "ACTIVE").status).toBe(1);
    expect(run("0190aaaa-0000-7000-8000-000000000000", "ACTIVE").status).toBe(1);
  });
});
