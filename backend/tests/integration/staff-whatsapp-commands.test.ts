import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Kitchen staff keyword commands over WhatsApp: HELP, LOW and PRESENT. A kitchen number is the kitchen staff's, never the
 * messwala's, and everything it does lands in its own mess only. The provider is a recording mock: nothing is sent.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const COOK = "+919876500301";
const BOSS = "+919876500302";
let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  mock = createMockProvider();
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
}, 60_000);

const owners = createOwnerService(prisma, { deliveryEnabled: true });
const queue = createAgentQueue(prisma, { model: fakeModel(() => call("my_attendance")).model });
const router = createInboundRouter(owners, createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
const say = (from: string, text: string, messId = w.messA) => router.handleInbound({ providerMessageId: `wamid.k.${++seq}`, from, text, messId }) as Promise<{ outcome: string }>;
async function replies() {
  const before = mock.sent.length;
  await createOwnerDispatcher(prisma, mock).run();
  await queue.run(mock);
  return mock.sent.slice(before).map((m) => ("text" in m ? m.text : m.kind));
}
async function link(who: Person, phone: string) {
  const code = (await as(w.server, who).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
  expect((await say(phone, `LINK ${code}`)).outcome).toBe("LINKED");
  await replies();
}

describe("kitchen staff commands", () => {
  it("HELP lists the kitchen commands, never the messwala's, and a messwala's HELP is a different answer", async () => {
    await link(w.kitchen, COOK);
    await link(w.boss, BOSS);
    expect((await say(COOK, "HELP")).outcome).toBe("STAFF_ANSWER_QUEUED");
    const [staff] = await replies();
    expect(staff).toMatch(/PRESENT/);
    expect(staff).toMatch(/LOW/);
    expect(staff).not.toMatch(/DUES|REVENUE|STUDENT /i);
    expect((await say(BOSS, "HELP")).outcome).toBe("HELP_QUEUED");
    const [owner] = await replies();
    expect(owner).not.toBe(staff);
    const links = await prisma.whatsAppOwnerLink.findMany({ select: { userId: true } });
    expect(links.map((l) => l.userId).sort()).toEqual([w.boss.id, w.kitchen.id].sort());
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("LOW files a shortage report for the kitchen's own mess, and the messwala's commands stay closed to it", async () => {
    await link(w.kitchen, COOK);
    expect((await say(COOK, "LOW Toor dal 5 kg")).outcome).toBe("STAFF_ANSWER_QUEUED");
    expect((await replies()).join("\n")).toContain("Toor dal");
    const reports = await prisma.shortageReport.findMany({ select: { messId: true, kind: true, item: true, unit: true } });
    expect(reports).toEqual([{ messId: w.messA, kind: "INGREDIENT", item: "Toor dal", unit: "kg" }]);
    expect(await prisma.shortageReport.count({ where: { messId: w.messB } })).toBe(0);
    await say(COOK, "dues");
    expect((await replies()).join("\n")).not.toMatch(/₹/);
    expect(await prisma.whatsAppOwnerAction.count()).toBe(0);
  });

  it("PRESENT marks the kitchen staff member present in their own mess only", async () => {
    await link(w.kitchen, COOK);
    expect((await say(COOK, "PRESENT")).outcome).toBe("STAFF_MARKED");
    expect((await replies())[0]).toContain("Present");
    expect(await prisma.staffAttendance.findMany({ select: { messId: true, markedById: true, status: true } })).toEqual([{ messId: w.messA, markedById: w.kitchen.id, status: "PRESENT" }]);
    expect(await prisma.staffAttendance.count({ where: { messId: w.messB } })).toBe(0);
  });

  it("a kitchen number written to another mess's WhatsApp number is not recognised there", async () => {
    await link(w.kitchen, COOK);
    for (const text of ["HELP", "PRESENT", "LOW Dal 5 kg"]) expect((await say(COOK, text, w.messB)).outcome).not.toMatch(/STAFF_|HELP_QUEUED|MARKED/);
    expect(await prisma.staffAttendance.count()).toBe(0);
    expect(await prisma.shortageReport.count()).toBe(0);
  });
});
