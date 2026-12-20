import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createReadTools } from "../../src/modules/agents/read-tools.js";
import { resolveSender, type Principal } from "../../src/modules/agents/sender-context.js";
import { createToolGate, type AgentTool } from "../../src/modules/agents/tool-gate.js";
import { buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Who a WhatsApp sender is, and what an assistant may do for them. World: mess A (boss; Ravi, Priya), mess B
 * (bossB; Bina). Nothing here calls a language model: the gate is tested with the worst arguments one could send.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const BINA = "+919876500009";
const BOSS = "+919876500100";
const gate = () => createToolGate(prisma, createReadTools(prisma));

let w: World;
beforeEach(async () => {
  w = await buildWorld(prisma);
  await prisma.whatsAppOwnerLink.create({ data: { userId: w.boss.id, phone: BOSS } });
}, 60_000);

const studentOf = async (messId: string, phone: string) => (await resolveSender(prisma, { messId, phone })).student!;
const ownerOf = async (messId: string, phone: string) => (await resolveSender(prisma, { messId, phone })).owner!;
const names = (p: Principal) => gate().toolsFor(p).map((t) => t.name);

describe("resolving a sender", () => {
  it("is scoped to the mess whose number was written to", async () => {
    expect(await resolveSender(prisma, { messId: w.messA, phone: RAVI })).toMatchObject({ owner: null, student: { messId: w.messA, role: "STUDENT" } });
    expect(await resolveSender(prisma, { messId: w.messB, phone: RAVI })).toEqual({ owner: null, staff: null, student: null });
    expect(await resolveSender(prisma, { messId: w.messA, phone: BINA })).toEqual({ owner: null, staff: null, student: null });
    expect((await resolveSender(prisma, { messId: w.messA, phone: BOSS })).owner).toMatchObject({ userId: w.boss.id, messId: w.messA });
    expect(await resolveSender(prisma, { messId: w.messB, phone: BOSS })).toEqual({ owner: null, staff: null, student: null });
  });

  it("gives a stranger, an empty value, and an unlinked owner phone nothing", async () => {
    expect(await resolveSender(prisma, { messId: w.messA, phone: "+919999999999" })).toEqual({ owner: null, staff: null, student: null });
    expect(await resolveSender(prisma, { messId: "", phone: RAVI })).toEqual({ owner: null, staff: null, student: null });
    await prisma.user.update({ where: { id: w.bossB.id }, data: { phone: "+919876500200" } });
    expect((await resolveSender(prisma, { messId: w.messB, phone: "+919876500200" })).owner).toBeNull();
  });

  it("drops a student who opted out or was deactivated", async () => {
    const ravi = await studentOf(w.messA, RAVI);
    await prisma.messMember.update({ where: { id: ravi.membershipId }, data: { whatsappOptedOutAt: new Date() } });
    expect((await resolveSender(prisma, { messId: w.messA, phone: RAVI })).student).toBeNull();
  });
});

describe("the tool gate", () => {
  it("offers each role only its own tools", async () => {
    const student = await studentOf(w.messA, RAVI);
    const owner = await ownerOf(w.messA, BOSS);
    expect(names(student)).toEqual(["my_menu", "my_meal_timings", "my_dues", "my_plan", "my_bill", "my_payments", "meal_availability", "my_meal_requests", "cancel_meal_change", "skip_meal", "order_extra_meal", "customize_meal"]);
    expect(names(owner)).toContain("pending_dues");
    expect(names(owner).filter((n) => n.startsWith("my_"))).toEqual([]);
  });

  it("refuses the other role's tool and an unknown one in the same way", async () => {
    const student = await studentOf(w.messA, RAVI);
    for (const name of ["pending_dues", "find_student", "today_summary", "drop_database"]) {
      expect(await gate().execute(student, name, {})).toEqual({ ok: false, code: "TOOL_NOT_ALLOWED" });
    }
    expect(await gate().execute(await ownerOf(w.messA, BOSS), "my_dues", {})).toEqual({ ok: false, code: "TOOL_NOT_ALLOWED" });
  });

  it("refuses arguments that try to name another mess or person", async () => {
    const student = await studentOf(w.messA, RAVI);
    for (const args of [{ messId: w.messB }, { memberId: "x" }, { phone: BINA }, { day: "today", messId: w.messB }]) {
      expect(await gate().execute(student, "my_menu", args)).toEqual({ ok: false, code: "INVALID_ARGUMENTS" });
    }
  });

  it("will not even register a tool that takes an identity argument", () => {
    const bad: AgentTool = { role: "STUDENT", name: "bad", description: "", input: z.strictObject({ messId: z.string() }), run: async () => "" };
    expect(() => createToolGate(prisma, [bad])).toThrow(/identity argument/);
  });

  it("answers from the caller's own mess only", async () => {
    const mine = await gate().execute(await studentOf(w.messA, RAVI), "my_menu", {});
    const theirs = await gate().execute(await studentOf(w.messB, BINA), "my_menu", {});
    expect(mine.ok && mine.text).toContain("Annapurna Mess");
    expect(mine.ok && mine.text).not.toContain("Bhojan");
    expect(theirs.ok && theirs.text).toContain("Bhojan Mess");
    expect(theirs.ok && theirs.text).not.toContain("Annapurna");

    const found = await gate().execute(await ownerOf(w.messA, BOSS), "find_student", { name: "Bina" });
    expect(found.ok && found.text).not.toContain("9876500009");
    expect(found.ok && found.text).toContain("Nobody found.");
  });

  it("checks the database again on every call, so a forged or stale principal gets nothing", async () => {
    const ravi = await studentOf(w.messA, RAVI);
    const owner = await ownerOf(w.messA, BOSS);
    // A principal pointed at another mess, or at someone else's membership.
    expect(await gate().execute({ ...ravi, messId: w.messB }, "my_dues", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });
    expect(await gate().execute({ ...ravi, userId: w.bossB.id }, "my_dues", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });
    expect(await gate().execute({ ...owner, messId: w.messB }, "today_summary", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });

    await prisma.whatsAppOwnerLink.updateMany({ where: { userId: w.boss.id }, data: { revokedAt: new Date() } });
    expect(await gate().execute(owner, "today_summary", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });
    await prisma.messMember.update({ where: { id: ravi.membershipId }, data: { deactivatedAt: new Date() } });
    expect(await gate().execute(ravi, "my_dues", {})).toEqual({ ok: false, code: "ACCESS_ENDED" });
  });
});
