import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { normalizeSender, parseCommand } from "../../src/modules/whatsapp/domain.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, WhatsAppSendError, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, buildWorld, messwala, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * A student linking their phone to a mess over WhatsApp, end to end through the real router and services, with the Meta
 * Cloud API replaced by the mock provider (nothing leaves the process). Covers: the word the student types (JOIN, or LINK
 * by mistake), a good / wrong / expired / used / foreign code, the answer a not-yet-joined student gets (was: silence),
 * HELP and STOP, +91 phone formats, a redelivered webhook event, and a send the provider rejects.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const NOW = () => new Date();
const student = (clock = NOW) => createWhatsAppService(prisma, { clock });
const router = (messId: string) => {
  const r = createInboundRouter(createOwnerService(prisma), student());
  return { handleInbound: (from: string, text: string, id = `wamid.${++seq}`) => r.handleInbound({ providerMessageId: id, from, text, messId }) as Promise<{ outcome: string } | null> };
};
const dispatcher = (provider = mock) => createWhatsAppDispatcher(prisma, provider, createMealsService(prisma, { clock: NOW }), { clock: NOW });
const enroll = async (name: string, phone: string, messId = w.messA, owner = w.boss) => {
  const res = await as(w.server, owner).post(`${base(messId)}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const codeFor = async (memberId: string, messId = w.messA, owner = w.boss, clock = NOW) => (await student(clock).createInvite(messwala(messId), memberId, actorOf(owner))).code;
const messagesOf = (memberId: string) => prisma.whatsAppMessage.findMany({ where: { memberId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const confirmed = async (memberId: string) => (await prisma.messMember.findUniqueOrThrow({ where: { id: memberId }, select: { whatsappConfirmedAt: true } })).whatsappConfirmedAt !== null;

const ASHA = "+919284984499"; // the number from the report: a +91 mobile
const BEN = "+919876500042";
let asha: string;
let ben: string;
let a: ReturnType<typeof router>;

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  asha = await enroll("Asha", ASHA);
  ben = await enroll("Ben", BEN);
  a = router(w.messA);
}, 60_000);

describe("the word the student types", () => {
  it("JOIN reads as the student's join in any case, with spaces or hyphens; LINK stays the messwala's word for the parser", () => {
    for (const text of ["JOIN ABCD-EFGH", "join abcd efgh", "START abcd-efgh", "  Join   abcdefgh "]) expect(parseCommand(text), text).toMatchObject({ command: "JOIN" });
    expect(parseCommand("LINK ABCD-EFGH")).toMatchObject({ command: "OTHER" });
  });

  it("+91 numbers arrive as digits without '+' and are normalised to E.164", () => {
    expect(normalizeSender("919284984499")).toBe("+919284984499");
    expect(normalizeSender("+919284984499")).toBe("+919284984499");
    expect(normalizeSender(" 919284984499 ")).toBe("+919284984499");
    expect(normalizeSender("12345")).toBeNull();
  });
});

describe("LINK <code> from a student", () => {
  it("links the right membership and answers with a confirmation (the report: 'LINK DJAC-H2JZ' got nothing)", async () => {
    const code = await codeFor(asha);
    const r = await a.handleInbound("919284984499", `LINK ${code.toLowerCase()}`);
    expect(r).toMatchObject({ outcome: "OPTED_IN" });
    expect(await confirmed(asha)).toBe(true);
    expect(await confirmed(ben)).toBe(false);
    await dispatcher().run();
    expect(mock.sent).toEqual([expect.objectContaining({ kind: "OPT_IN_CONFIRMED", to: ASHA, messName: "Annapurna Mess" })]);
  });

  it("JOIN still works the same way, and a messwala's own LINK code is still the messwala's", async () => {
    const code = await codeFor(asha);
    expect(await a.handleInbound(ASHA, `JOIN ${code}`)).toMatchObject({ outcome: "OPTED_IN" });
    // A code that is neither a messwala link code nor a student's is the messwala path's "no match" (no student join happens).
    expect(await a.handleInbound(BEN, "LINK ZZZZ-ZZZZ")).toMatchObject({ outcome: "LINK_NO_MATCH" });
    expect(await confirmed(ben)).toBe(false);
  });

  it("a wrong code: the student is told it did not work and how to join; nothing is linked", async () => {
    const r = await a.handleInbound(ASHA, "JOIN ZZZZ-ZZZZ");
    expect(r).toMatchObject({ outcome: "JOIN_NO_MATCH" });
    expect(await confirmed(asha)).toBe(false);
    await dispatcher().run();
    expect(mock.sent).toHaveLength(1);
    expect(mock.sent[0]).toMatchObject({ kind: "STUDENT_INFO", to: ASHA });
    expect(JSON.stringify(mock.sent[0])).toMatch(/did not work/);
    expect(JSON.stringify(mock.sent[0])).toMatch(/JOIN <your code>/);
    expect(JSON.stringify(mock.sent[0])).not.toMatch(/Ben|menu|due/i); // no mess data
  });

  it("an expired code, a used code, and a code made for someone else are all 'did not work'", async () => {
    const expired = await codeFor(asha, w.messA, w.boss, () => new Date(Date.now() - 30 * 86_400_000)); // made a month ago
    expect(await a.handleInbound(ASHA, `JOIN ${expired}`)).toMatchObject({ outcome: "JOIN_NO_MATCH" });

    const bens = await codeFor(ben);
    expect(await a.handleInbound(ASHA, `JOIN ${bens}`)).toMatchObject({ outcome: "JOIN_NO_MATCH" }); // not her number's membership
    expect(await confirmed(ben)).toBe(false);

    expect(await a.handleInbound(BEN, `JOIN ${bens}`)).toMatchObject({ outcome: "OPTED_IN" });
    expect(await a.handleInbound(BEN, `JOIN ${bens}`)).toMatchObject({ outcome: "JOIN_NO_MATCH" }); // spent
    expect(await confirmed(asha)).toBe(false);
  });

  it("already linked: sending the code again changes nothing and stays linked", async () => {
    const code = await codeFor(asha);
    expect(await a.handleInbound(ASHA, `JOIN ${code}`)).toMatchObject({ outcome: "OPTED_IN" });
    // The messwala cannot make a new code for a student who already joined: a spent code is simply "did not work".
    expect(await a.handleInbound(ASHA, `JOIN ${code}`)).toMatchObject({ outcome: "JOIN_NO_MATCH" });
    expect(await confirmed(asha)).toBe(true);
  });

  it("a code of another mess does not link on this mess's number (tenant isolation), and the stranger gets nothing", async () => {
    const ashaB = await enroll("Asha B", ASHA, w.messB, w.bossB);
    const codeB = await codeFor(ashaB, w.messB, w.bossB);
    expect(await a.handleInbound(ASHA, `LINK ${codeB}`)).toMatchObject({ outcome: "JOIN_NO_MATCH" });
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: ashaB } })).whatsappConfirmedAt).toBeNull();
    // A number that is nobody's student here is never answered (there is no membership to reply to).
    await a.handleInbound("919000000000", "JOIN ZZZZ-ZZZZ");
    await a.handleInbound("919000000000", "HELP");
    await dispatcher().run();
    expect(mock.sent.every((m) => (m as { to: string }).to === ASHA)).toBe(true);
    expect(await prisma.whatsAppMessage.count({ where: { memberId: { notIn: [asha, ben] }, messId: w.messA } })).toBe(0);
  });
});

describe("HELP, STOP and other commands before and after joining", () => {
  it("HELP from a student who has not joined yet is answered with how to join, once an hour, and no mess data", async () => {
    expect(await a.handleInbound(ASHA, "help")).toMatchObject({ outcome: "HELP_FALLBACK" });
    expect(await a.handleInbound(ASHA, "HELP")).toMatchObject({ outcome: "INFO_NOT_ALLOWED" }); // throttled
    await dispatcher().run();
    expect(mock.sent).toHaveLength(1);
    expect(JSON.stringify(mock.sent[0])).toMatch(/not joined/);
  });

  it("MENU, DUES and PASS before joining get no data: the only answer is how to join (pass: not allowed)", async () => {
    expect(await a.handleInbound(ASHA, "MENU")).toMatchObject({ outcome: "HELP_FALLBACK" });
    expect(await a.handleInbound(ASHA, "DUES")).toMatchObject({ outcome: "INFO_NOT_ALLOWED" });
    expect(await a.handleInbound(ASHA, "PASS")).toMatchObject({ outcome: "PASS_NOT_ALLOWED" });
    await dispatcher().run();
    expect(mock.sent).toHaveLength(1);
  });

  it("after joining, HELP, MENU, DUES, TIMINGS, PLAN and PASS are all understood and queue a reply", async () => {
    await a.handleInbound(ASHA, `JOIN ${await codeFor(asha)}`);
    await dispatcher().run();
    for (const text of ["HELP", "menu", "  DUES ", "Timings", "plan"]) {
      const r = await a.handleInbound(ASHA, text);
      expect(r, text).toMatchObject({ outcome: "INFO_QUEUED" });
    }
    expect(await a.handleInbound(ASHA, "pass")).toMatchObject({ outcome: expect.stringMatching(/PASS_/) });
  });

  it("STOP ends all messages, including the 'how to join' replies, and a student who stopped is never answered again", async () => {
    await a.handleInbound(ASHA, `JOIN ${await codeFor(asha)}`);
    expect(await a.handleInbound(ASHA, "STOP")).toMatchObject({ outcome: "OPTED_OUT" });
    await dispatcher().run();
    mock.sent.length = 0;
    await a.handleInbound(ASHA, "HELP");
    await a.handleInbound(ASHA, "JOIN ZZZZ-ZZZZ");
    await dispatcher().run();
    expect(mock.sent).toHaveLength(0);
  });
});

describe("the webhook and the Cloud API", () => {
  it("a redelivered event (same provider message id) is processed once and answered once", async () => {
    const code = await codeFor(asha);
    expect(await a.handleInbound(ASHA, `LINK ${code}`, "wamid.same")).toMatchObject({ outcome: "OPTED_IN" });
    expect(await a.handleInbound(ASHA, `LINK ${code}`, "wamid.same")).toMatchObject({ outcome: "DUPLICATE" });
    await dispatcher().run();
    expect(mock.sent).toHaveLength(1);
  });

  it("a send the Cloud API rejects is not silent: the message is retried, then failed with a safe error code", async () => {
    await a.handleInbound(ASHA, `JOIN ${await codeFor(asha)}`);
    const failing = createMockProvider();
    failing.failNext(new WhatsAppSendError("131030", false));
    const result = await dispatcher(failing).run();
    expect(result.failed + result.retried).toBe(1);
    const [m] = await messagesOf(asha);
    expect(m!.status).not.toBe("SENT");
    expect(m!.lastError).toBeTruthy();
    expect(JSON.stringify(m)).not.toMatch(/token|secret|Bearer/i);
  });
});
