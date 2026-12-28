import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Kitchen staff on WhatsApp and self-attendance on the web. World: mess A (boss, kitchen staff; Ravi a student),
 * mess B (bossB).
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const COOK = "+919876500301";
const RAVI = "+919876500001";

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  mock = createMockProvider();
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
}, 60_000);

const owners = createOwnerService(prisma, { deliveryEnabled: true });
const fake = fakeModel(() => call("my_attendance"));
const queue = createAgentQueue(prisma, { model: fake.model });
const router = createInboundRouter(owners, createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
const say = (from: string, text: string, messId = w.messA) => router.handleInbound({ providerMessageId: `wamid.s.${++seq}`, from, text, messId }) as Promise<{ outcome: string }>;
async function replies() {
  const before = mock.sent.length;
  await createOwnerDispatcher(prisma, mock).run();
  await queue.run(mock);
  return mock.sent.slice(before).map((m) => ("text" in m ? m.text : m.kind));
}
const makeCode = async () => (await as(w.server, w.kitchen).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
async function linkCook() {
  expect((await say(COOK, `LINK ${await makeCode()}`)).outcome).toBe("LINKED");
  return (await replies())[0]!;
}
const records = () => prisma.staffAttendance.findMany({ select: { status: true, markedById: true, messId: true } });

describe("linking", () => {
  it("a staff code links only on the staff member's own mess number", async () => {
    const code = await makeCode();
    expect((await say(COOK, `LINK ${code}`, w.messB)).outcome).toBe("LINK_NO_MATCH");
    expect(await prisma.whatsAppOwnerLink.count()).toBe(0);
    // The wrong number is answered (it used to be silent), without naming any mess.
    const [refused] = await replies();
    expect(refused).toMatch(/not valid for this WhatsApp number/);
    expect((await say(COOK, `LINK ${code}`)).outcome).toBe("LINKED");
    const [text] = await replies();
    console.log(`> LINK code\n${text}`);
    expect(text).toContain("staff account");
  });

  it("gives no owner permission: owner questions and commands reach no owner data", async () => {
    await linkCook();
    for (const text of ["dues", "revenue", "student ravi", "stock", "YES 123456", "used 2 kg rice"]) await say(COOK, text);
    const out = (await replies()).join("\n");
    expect(out).not.toMatch(/Ravi|₹|revenue|Rice/i);
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });
});

describe("self-attendance on WhatsApp", () => {
  it("UNLINK disconnects the staff number, after which nothing is marked", async () => {
    await linkCook();
    expect((await say(COOK, "UNLINK")).outcome).toBe("UNLINKED");
    expect((await replies()).join()).toContain("no longer linked");
    await say(COOK, "PRESENT");
    expect(await records()).toEqual([]);
  });

  it("marks once, never overrides the messwala, and reports the month", async () => {
    await linkCook();
    expect((await say(COOK, "PRESENT")).outcome).toBe("STAFF_MARKED");
    const [marked] = await replies();
    console.log(`> PRESENT\n${marked}`);
    expect(marked).toContain("Present");
    expect(await records()).toEqual([{ status: "PRESENT", markedById: w.kitchen.id, messId: w.messA }]);
    expect((await say(COOK, "present")).outcome).toBe("STAFF_ALREADY_MARKED");

    await prisma.staffAttendance.updateMany({ data: { status: "ABSENT" } });
    await say(COOK, "PRESENT");
    const answers = await replies();
    expect(answers.at(-1)).toContain("Absent");
    expect((await records())[0]!.status).toBe("ABSENT");

    await say(COOK, "ATTENDANCE");
    const [month] = await replies();
    console.log(`> ATTENDANCE\n${month}`);
    expect(month).toContain("absent 1");
    expect(await prisma.auditLog.count({ where: { action: "attendance.marked", actorUserId: w.kitchen.id } })).toBe(1);
  });

  it("free text goes to the agent with only the staff function, and marks nothing", async () => {
    await linkCook();
    fake.requests.length = 0;
    expect((await say(COOK, "was I there this month")).outcome).toBe("AGENT_QUEUED");
    const [text] = await replies();
    console.log(`> was I there this month\n${text}`);
    expect(text).toContain("Present 0");
    expect(fake.requests[0]!.tools.map((t) => t.name).filter((n) => !n.startsWith("reply_") && !n.startsWith("ask_"))).toEqual(["my_attendance", "report_shortage", "my_shortage_reports"]);
    expect(await records()).toEqual([]);
  });

  it("stops at once when the staff member is deactivated, and forgets their memory", async () => {
    await linkCook();
    await say(COOK, "was I there this month");
    await replies();
    expect(await prisma.conversationTurn.count({ where: { userId: w.kitchen.id } })).toBe(1);
    await prisma.messMember.updateMany({ where: { userId: w.kitchen.id }, data: { deactivatedAt: new Date() } });
    expect(await prisma.conversationTurn.count({ where: { userId: w.kitchen.id } })).toBe(0);
    await say(COOK, "PRESENT");
    expect(await replies()).toEqual([]);
    expect(await records()).toEqual([]);
  });
});

describe("self-attendance on the web, and the messwala's manual marking", () => {
  const own = "/api/v1/kitchen/attendance";
  it("staff see and mark only their own; the messwala and strangers cannot use the staff route", async () => {
    const before = await as(w.server, w.kitchen).get(own);
    expect(before.body).toMatchObject({ today: null });
    const marked = await as(w.server, w.kitchen).post(own, { memberId: w.ravi, status: "ABSENT" });
    expect(marked.status).toBe(201);
    expect(marked.body).toMatchObject({ today: "PRESENT", month: { present: 1 } });
    expect((await as(w.server, w.kitchen).post(own)).status).toBe(409);
    expect((await as(w.server, w.boss).get(own)).status).toBe(404); // as every kitchen route answers a non-member
    expect((await request(w.server).get(own)).status).toBe(401);
    // The same record is what the messwala sees.
    const day = await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/attendance`);
    expect(day.body.staff[0].record).toMatchObject({ status: "PRESENT" });
    expect((await as(w.server, w.kitchen).get(`/api/v1/messes/${w.messA}/attendance`)).status).toBe(403);
  });
});

describe("delivery state of the keyword queues after a worker is lost", () => {
  it.each([
    ["before the send began", null, "SENT", 1],
    ["after the send began", new Date(Date.now() - 600_000), "UNCERTAIN", 0],
  ])("%s → %s", async (_label, sendStartedAt, status, sent) => {
    await linkCook();
    await say(COOK, "ATTENDANCE");
    await prisma.whatsAppOwnerMessage.updateMany({ where: { status: "QUEUED" }, data: { status: "SENDING", attempts: 1, lastAttemptAt: new Date(Date.now() - 600_000), sendStartedAt } });
    mock.sent.length = 0;
    await createOwnerDispatcher(prisma, mock).run();
    expect(mock.sent).toHaveLength(sent);
    expect(await prisma.whatsAppOwnerMessage.findFirst({ where: { topic: "STAFF_MONTH" }, select: { status: true } })).toEqual({ status });
  });
});

describe("delivery state of the student queue after a worker is lost", () => {
  it.each([
    ["before the send began", null, "SENT", 1],
    ["after the send began", new Date(Date.now() - 600_000), "UNCERTAIN", 0],
  ])("%s → %s", async (_label, sendStartedAt, status, sent) => {
    await say(RAVI, "MENU");
    const { count } = await prisma.whatsAppMessage.updateMany({ where: { status: "QUEUED", kind: "STUDENT_INFO" }, data: { status: "SENDING", attempts: 1, lastAttemptAt: new Date(Date.now() - 600_000), sendStartedAt } });
    expect(count).toBe(1);
    await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).run();
    expect(mock.sent).toHaveLength(sent);
    expect(await prisma.whatsAppMessage.findFirst({ where: { kind: "STUDENT_INFO" }, select: { status: true } })).toEqual({ status });
  });
});
