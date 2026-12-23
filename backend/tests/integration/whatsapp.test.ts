import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createDisabledProvider, createMockProvider, WhatsAppSendError, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, messwala, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * WhatsApp W1–W2 against the real disposable database: opt-in with a one-time code handed over in person and sent
 * from the enrolled number (identity matching), opt-out (student STOP and messwala-recorded), idempotent inbound
 * processing, meal-pass delivery through the existing pass service, retries, permanent failures, stale sends,
 * delivery receipts, concurrency, HTTP permissions (no kitchen access, no phone numbers) and tenant isolation.
 * Fixed clocks; the mock provider (nothing leaves the process).
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const boss = () => as(w.server, w.boss);
const wa = (t: Date) => createWhatsAppService(prisma, { clock: () => t });
const dispatcher = (t: Date, provider = mock) => createWhatsAppDispatcher(prisma, provider, createMealsService(prisma, { clock: () => t }), { clock: () => t });
const inbound = (t: Date, from: string, text: string, providerMessageId = `wamid.${++seq}`) => wa(t).handleInbound({ providerMessageId, from, text });
const enroll = async (name: string, phone: string, messId = w.messA, owner = w.boss) => {
  const res = await as(w.server, owner).post(`${base(messId)}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const invite = async (memberId: string, t: Date) => (await wa(t).createInvite(messwala(w.messA), memberId, actorOf(w.boss))).code;
const member = (id: string) => prisma.messMember.findUniqueOrThrow({ where: { id }, select: { whatsappConfirmedAt: true, whatsappOptedOutAt: true } });
const messagesOf = (memberId: string) => prisma.whatsAppMessage.findMany({ where: { memberId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

const ASHA = "+919876500041";
const BEN = "+919876500042";
let asha: string;
let ben: string;

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  asha = await enroll("Asha", ASHA);
  ben = await enroll("Ben", BEN);
}, 60_000);

describe("W1 · opt-in", () => {
  it("a code handed over in person, sent from the enrolled number, confirms exactly that membership — once", async () => {
    const t = new Date();
    const before = await boss().get(`${base()}/students/${asha}/whatsapp`);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ state: "NOT_INVITED", confirmedAt: null, invite: null, deliveryEnabled: false });

    const created = await boss().post(`${base()}/students/${asha}/whatsapp/invite`);
    expect(created.status).toBe(201);
    expect(created.headers["cache-control"]).toBe("no-store");
    expect(created.body.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(created.body.instruction).toBe(`JOIN ${created.body.code}`);
    expect((await boss().get(`${base()}/students/${asha}/whatsapp`)).body.state).toBe("INVITED");
    // Nothing is sent to the student before they opt in; the code is never stored or audited in clear.
    expect(await prisma.whatsAppMessage.count()).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "whatsapp.invite_created" } });
    expect(JSON.stringify(audit)).not.toContain(created.body.code.replace("-", ""));
    expect(JSON.stringify(await prisma.whatsAppInvite.findMany())).not.toContain(created.body.code.replace("-", ""));

    // Digits without "+", lower case, spaces: all normalized. Same provider id twice: processed once.
    const code = created.body.code.toLowerCase().replace("-", " ");
    const first = await inbound(t, ASHA.slice(1), `join ${code}`, "wamid.dup");
    expect(first.outcome).toBe("OPTED_IN");
    expect((await inbound(t, ASHA.slice(1), `join ${code}`, "wamid.dup")).outcome).toBe("DUPLICATE");
    expect((await member(asha)).whatsappConfirmedAt).not.toBeNull();
    expect((await member(ben)).whatsappConfirmedAt).toBeNull();
    const consents = await prisma.whatsAppConsent.findMany({ where: { memberId: asha } });
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ kind: "OPT_IN", source: "STUDENT_WHATSAPP", inboundId: first.inboundId, recordedBy: null });
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.opted_in", targetId: asha } })).toBe(1);
    // A used code is spent.
    expect((await inbound(t, ASHA, `JOIN ${created.body.code}`)).outcome).toBe("JOIN_NO_MATCH");

    // The reply names the mess only, and "sent" is never "delivered".
    expect(await dispatcher(t).run()).toEqual({ sent: 1, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 });
    expect(mock.sent).toEqual([expect.objectContaining({ kind: "OPT_IN_CONFIRMED", to: ASHA, messName: "Annapurna Mess" })]);
    const [msg] = await messagesOf(asha);
    expect(msg).toMatchObject({ status: "SENT", attempts: 1, deliveredAt: null });
    const d = dispatcher(t);
    expect(await d.recordStatus({ providerMessageId: msg!.providerMessageId!, status: "DELIVERED", at: t })).toBe(true);
    expect(await d.recordStatus({ providerMessageId: msg!.providerMessageId!, status: "READ", at: t })).toBe(true);
    expect(await d.recordStatus({ providerMessageId: msg!.providerMessageId!, status: "DELIVERED", at: t })).toBe(false); // never backwards
    expect(await d.recordStatus({ providerMessageId: "unknown", status: "DELIVERED", at: t })).toBe(false);
    const after = await boss().get(`${base()}/students/${asha}/whatsapp`);
    expect(after.body).toMatchObject({ state: "CONFIRMED", invite: null, consents: [{ kind: "OPT_IN", source: "STUDENT_WHATSAPP" }], messages: [{ kind: "OPT_IN_CONFIRMED", status: "READ" }] });
  });

  it("identity matching: another number, an expired, replaced or revoked code, or an inactive student never confirms; failures are rate-limited", async () => {
    const t = new Date("2027-01-10T10:00:00.000Z");
    const code = await invite(asha, t);
    // Ben has Asha's code: wrong number. A stranger has it too.
    expect((await inbound(t, BEN, `JOIN ${code}`)).outcome).toBe("JOIN_NO_MATCH");
    expect((await inbound(t, "+919876500099", `JOIN ${code}`)).outcome).toBe("JOIN_NO_MATCH");
    expect((await inbound(t, ASHA, "JOIN NOTACODE")).outcome).toBe("JOIN_NO_MATCH");
    // Expired after 48 hours.
    expect((await inbound(new Date(t.getTime() + 48 * 3_600_000), ASHA, `JOIN ${code}`)).outcome).toBe("JOIN_NO_MATCH");
    // A new code replaces the old one.
    const second = await invite(asha, t);
    expect((await inbound(t, ASHA, `JOIN ${code}`)).outcome).toBe("JOIN_NO_MATCH");
    // Revoked.
    expect((await boss().post(`${base()}/students/${asha}/whatsapp/invite/revoke`)).body).toEqual({ revoked: 1 });
    expect((await inbound(t, ASHA, `JOIN ${second}`)).outcome).toBe("JOIN_NO_MATCH");
    // Deactivated after the code was made.
    const third = await invite(asha, t);
    expect((await boss().post(`${base()}/students/${asha}/deactivate`)).status).toBe(200);
    expect((await inbound(t, ASHA, `JOIN ${third}`)).outcome).toBe("JOIN_NO_MATCH");
    expect((await member(asha)).whatsappConfirmedAt).toBeNull();
    expect(await prisma.whatsAppConsent.count()).toBe(0);
    expect((await boss().post(`${base()}/students/${asha}/whatsapp/invite`)).body.error.code).toBe("STUDENT_INACTIVE");

    // Ben: 5 failures in an hour, then even his own valid code is ignored until the hour passes.
    const bens = await invite(ben, t);
    for (let i = 0; i < 4; i += 1) expect((await inbound(t, BEN, "JOIN AAAA-AAAA")).outcome).toBe("JOIN_NO_MATCH");
    expect((await inbound(t, BEN, `JOIN ${bens}`)).outcome).toBe("JOIN_RATE_LIMITED");
    expect((await inbound(new Date(t.getTime() + 3_600_001), BEN, `JOIN ${bens}`)).outcome).toBe("OPTED_IN");
    // Already confirmed: no new code.
    expect((await boss().post(`${base()}/students/${ben}/whatsapp/invite`)).body.error.code).toBe("WHATSAPP_ALREADY_CONFIRMED");
  });

  it("the database refuses an opt-in not made by the student with a code, and any change to consent history", async () => {
    const t = new Date();
    await inbound(t, ASHA, `JOIN ${await invite(asha, t)}`);
    await expect(
      prisma.whatsAppConsent.create({ data: { messId: w.messA, memberId: ben, kind: "OPT_IN", source: "MESSWALA_RECORDED", recordedBy: w.boss.id } }),
    ).rejects.toThrow(/whatsapp_consents_opt_in_chk|whatsapp_consents_evidence_chk/);
    await expect(prisma.$executeRaw`UPDATE whatsapp_consents SET kind = 'OPT_OUT'`).rejects.toThrow(/WHATSAPP_CONSENT_APPEND_ONLY/);
    await expect(prisma.$executeRaw`DELETE FROM whatsapp_consents`).rejects.toThrow(/WHATSAPP_CONSENT_APPEND_ONLY/);
  });
});

describe("W1 · opt-out", () => {
  it("STOP opts out of every mess, cancels queued messages and sends nothing more; the meal itself is unaffected", async () => {
    const t = new Date();
    await inbound(t, ASHA, `JOIN ${await invite(asha, t)}`);
    // Asha is also a student of mess B (confirmed there too).
    const ashaB = await enroll("Asha B", ASHA, w.messB, w.bossB);
    const codeB = (await wa(t).createInvite(messwala(w.messB), ashaB, actorOf(w.bossB))).code;
    await inbound(t, ASHA, `JOIN ${codeB}`);
    expect(await prisma.whatsAppMessage.count({ where: { status: "QUEUED" } })).toBe(2);

    const stop = await inbound(t, ASHA, "stop");
    expect(stop.outcome).toBe("OPTED_OUT");
    for (const id of [asha, ashaB]) {
      expect((await member(id)).whatsappOptedOutAt).not.toBeNull();
      expect(await prisma.whatsAppConsent.count({ where: { memberId: id, kind: "OPT_OUT", source: "STUDENT_WHATSAPP" } })).toBe(1);
    }
    expect((await messagesOf(asha))[0]).toMatchObject({ status: "CANCELLED", detail: "OPTED_OUT" });
    expect(await dispatcher(t).run()).toEqual({ sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 });
    expect(mock.sent).toHaveLength(0);
    expect((await inbound(t, ASHA, "STOP")).outcome).toBe("NOTHING_TO_STOP");
    expect((await inbound(t, ASHA, "PASS")).outcome).toBe("PASS_NOT_ALLOWED");
    expect(await prisma.whatsAppMessage.count({ where: { status: "QUEUED" } })).toBe(0);

    // Still a member who eats: a pass by another channel is issued; only WhatsApp delivery is refused.
    const D = day(w.m(0), 10);
    await publishRange(w, D, D);
    await boss().post(`${base()}/billing/subscriptions`, { memberId: asha, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    const meals = createMealsService(prisma, { clock: () => at(D, "12:15") });
    await expect(meals.issuePass({ messId: w.messA, memberId: asha, date: D, mealTypeId: w.meal.Lunch, channel: "WHATSAPP" })).rejects.toMatchObject({ refusal: "NO_WHATSAPP_CONSENT" });
    await expect(meals.issuePass({ messId: w.messA, memberId: asha, date: D, mealTypeId: w.meal.Lunch, channel: "DEV" })).resolves.toMatchObject({ date: D });

    // Opting in again needs a new code from the mess.
    expect((await boss().get(`${base()}/students/${asha}/whatsapp`)).body.state).toBe("OPTED_OUT");
    await inbound(t, ASHA, `JOIN ${await invite(asha, t)}`);
    expect(await member(asha)).toMatchObject({ whatsappOptedOutAt: null });
    expect((await boss().get(`${base()}/students/${asha}/whatsapp`)).body.state).toBe("CONFIRMED");
  });

  it("a messwala records an opt-out the student asked for in person (confirmed, audited, once)", async () => {
    const t = new Date();
    await inbound(t, ASHA, `JOIN ${await invite(asha, t)}`);
    expect((await boss().post(`${base()}/students/${asha}/whatsapp/opt-out`, {})).status).toBe(400);
    const res = await boss().post(`${base()}/students/${asha}/whatsapp/opt-out`, { confirm: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ state: "OPTED_OUT", consents: [{ kind: "OPT_OUT", source: "MESSWALA_RECORDED", recordedByName: "Boss" }, { kind: "OPT_IN" }] });
    expect((await messagesOf(asha))[0]).toMatchObject({ status: "CANCELLED", detail: "OPTED_OUT" });
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.opted_out", targetId: asha, actorUserId: w.boss.id } })).toBe(1);
    expect((await boss().post(`${base()}/students/${asha}/whatsapp/opt-out`, { confirm: true })).body.error.code).toBe("WHATSAPP_ALREADY_OPTED_OUT");
  });
});

describe("W2 · meal-pass delivery", () => {
  const optIn = async (memberId: string, phone: string) => {
    const t = new Date();
    await inbound(t, phone, `JOIN ${await invite(memberId, t)}`);
    await dispatcher(t).run();
    mock.sent.length = 0;
  };

  it("PASS issues a fresh pass through the meal-pass service at send time; the token is never stored; the kitchen scans it", async () => {
    await optIn(asha, ASHA);
    const D = day(w.m(0), 10);
    await publishRange(w, D, D);
    await boss().post(`${base()}/billing/subscriptions`, { memberId: asha, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    const t = at(D, "12:15");

    expect((await inbound(t, ASHA, "pass")).outcome).toBe("PASS_QUEUED");
    expect((await inbound(t, ASHA, "QR")).outcome).toBe("PASS_QUEUED"); // already waiting: no second message
    expect(await prisma.whatsAppMessage.count({ where: { memberId: asha, kind: "MEAL_PASS" } })).toBe(1);
    expect(await dispatcher(t).run()).toMatchObject({ sent: 1 });
    const [sent] = mock.sent;
    expect(sent).toMatchObject({ kind: "MEAL_PASS", to: ASHA, messName: "Annapurna Mess", mealName: "Lunch", date: D });
    const token = (sent as { token: string }).token;
    const row = (await messagesOf(asha)).find((m) => m.kind === "MEAL_PASS")!;
    expect(row).toMatchObject({ status: "SENT", passId: expect.any(String) });
    expect(await prisma.mealPass.findUniqueOrThrow({ where: { id: row.passId! } })).toMatchObject({ channel: "WHATSAPP", memberId: asha });
    const everything = JSON.stringify([await prisma.whatsAppMessage.findMany(), await prisma.whatsAppInbound.findMany(), await prisma.auditLog.findMany()]);
    expect(everything).not.toContain(token);
    expect(everything).not.toContain("9876500041");

    const meals = createMealsService(prisma, { clock: () => at(D, "12:20") });
    await expect(meals.collect(kitchenOf(w.messA, w.kitchenMemberId), token, actorOf(w.kitchen))).resolves.toMatchObject({ status: "COLLECTED" });

    // After collecting: the pass service refuses, the student is told why (once).
    await inbound(at(D, "12:30"), ASHA, "PASS");
    await dispatcher(at(D, "12:30")).run();
    expect((await messagesOf(asha)).filter((m) => m.kind === "MEAL_PASS").map((m) => [m.status, m.detail])).toEqual([["SENT", null], ["CANCELLED", "ALREADY_COLLECTED"]]);
    await dispatcher(at(D, "12:30")).run();
    expect(mock.sent.at(-1)).toMatchObject({ kind: "PASS_UNAVAILABLE", reason: "ALREADY_COLLECTED" });

    // No meal open: told so. Unknown or not-opted-in numbers: nothing at all.
    expect((await inbound(at(D, "09:00"), ASHA, "PASS")).outcome).toBe("PASS_NONE_OPEN");
    expect((await messagesOf(asha)).filter((m) => m.detail === "NO_MEAL_OPEN")).toHaveLength(1);
    const queued = await prisma.whatsAppMessage.count();
    expect((await inbound(t, "+919876500099", "PASS")).outcome).toBe("PASS_NOT_ALLOWED");
    expect((await inbound(t, BEN, "PASS")).outcome).toBe("PASS_NOT_ALLOWED");
    expect((await inbound(t, BEN, "hello")).outcome).toBe("INFO_NOT_ALLOWED"); // a question, but Ben never opted in: silence
    expect((await inbound(t, BEN, "thanks")).outcome).toBe("IGNORED");
    expect(await prisma.whatsAppMessage.count()).toBe(queued);
  });

  it("retries with backoff, fails permanently on an invalid number, re-queues a crashed send, issues a fresh pass per attempt, and never double-sends under concurrency", async () => {
    await optIn(asha, ASHA);
    await optIn(ben, BEN);
    const D = day(w.m(0), 10);
    await publishRange(w, D, D);
    for (const id of [asha, ben]) await boss().post(`${base()}/billing/subscriptions`, { memberId: id, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    const t0 = at(D, "12:00");

    // Retryable failure, then success: a new pass each attempt, the first revoked.
    await inbound(t0, ASHA, "PASS");
    mock.failNext(new WhatsAppSendError("PROVIDER_UNAVAILABLE", true));
    expect(await dispatcher(t0).run()).toMatchObject({ retried: 1 });
    let row = (await messagesOf(asha)).at(-1)!;
    expect(row).toMatchObject({ status: "QUEUED", attempts: 1, lastError: "PROVIDER_UNAVAILABLE", nextAttemptAt: new Date(t0.getTime() + 30_000) });
    expect(await dispatcher(new Date(t0.getTime() + 29_000)).run()).toMatchObject({ sent: 0 }); // not yet due
    expect(await dispatcher(new Date(t0.getTime() + 30_000)).run()).toMatchObject({ sent: 1 });
    row = (await messagesOf(asha)).at(-1)!;
    expect(row).toMatchObject({ status: "SENT", attempts: 2, lastError: null });
    expect(await prisma.mealPass.count({ where: { memberId: asha, revokedAt: { not: null } } })).toBe(1);

    // Permanent: not a WhatsApp number. No retry.
    await inbound(t0, BEN, "PASS");
    mock.failNext(new WhatsAppSendError("INVALID_RECIPIENT", false));
    expect(await dispatcher(t0).run()).toMatchObject({ failed: 1 });
    expect((await messagesOf(ben)).at(-1)).toMatchObject({ status: "FAILED", attempts: 1, lastError: "INVALID_RECIPIENT", failedAt: t0 });

    // Five retryable failures → FAILED.
    const t1 = at(D, "12:30");
    await inbound(t1, BEN, "PASS");
    let clock = t1;
    for (let i = 0; i < 5; i += 1) {
      mock.failNext(new WhatsAppSendError("PROVIDER_UNAVAILABLE", true));
      await dispatcher(clock).run();
      clock = new Date(clock.getTime() + 11 * 60_000);
    }
    expect((await messagesOf(ben)).at(-1)).toMatchObject({ status: "FAILED", attempts: 5, lastError: "PROVIDER_UNAVAILABLE" });

    // A crashed sender left a row SENDING: after 5 minutes it is re-queued (delivery unknown) and sent.
    const t2 = at(D, "13:00");
    await inbound(t2, ASHA, "PASS");
    const crashed = (await messagesOf(asha)).at(-1)!;
    await prisma.whatsAppMessage.update({ where: { id: crashed.id }, data: { status: "SENDING", attempts: 1, lastAttemptAt: t2 } });
    expect(await dispatcher(new Date(t2.getTime() + 60_000)).run()).toMatchObject({ sent: 0 });
    expect(await dispatcher(new Date(t2.getTime() + 5 * 60_000 + 1)).run()).toMatchObject({ sent: 1 });
    expect(await prisma.whatsAppMessage.findUniqueOrThrow({ where: { id: crashed.id } })).toMatchObject({ status: "SENT", attempts: 2 });

    // Disabled provider: nothing is claimed or sent; messages wait.
    await inbound(at(D, "13:10"), BEN, "PASS");
    expect(await dispatcher(at(D, "13:10"), createDisabledProvider() as never).run()).toEqual({ sent: 0, failed: 0, retried: 0, cancelled: 0, uncertain: 0, templateRequired: 0 });
    expect((await messagesOf(ben)).at(-1)).toMatchObject({ status: "QUEUED", attempts: 0 });

    // Concurrency: two runners, each message sent once.
    await inbound(at(D, "13:10"), ASHA, "PASS");
    const before = mock.sent.length;
    const results = await Promise.all([dispatcher(at(D, "13:10")).run(), dispatcher(at(D, "13:10")).run()]);
    expect(results.reduce((s, r) => s + r.sent, 0)).toBe(2);
    expect(mock.sent.length - before).toBe(2);
    expect(new Set(mock.sent.slice(before).map((m) => m.to)).size).toBe(2);
  });
});

describe("permissions and isolation", () => {
  it("kitchen staff have no WhatsApp route; another mess sees nothing; no phone number in any response", async () => {
    const t = new Date();
    await inbound(t, ASHA, `JOIN ${await invite(asha, t)}`);
    const kitchen = as(w.server, w.kitchen);
    for (const res of [
      await kitchen.get(`${base()}/students/${asha}/whatsapp`),
      await kitchen.post(`${base()}/students/${asha}/whatsapp/invite`),
      await kitchen.post(`${base()}/students/${asha}/whatsapp/opt-out`, { confirm: true }),
      await kitchen.get(`${base()}/whatsapp/messages`),
    ]) expect(res.status).toBe(403);

    const other = as(w.server, w.bossB);
    expect((await other.get(`${base()}/students/${asha}/whatsapp`)).status).toBe(404); // not a member of mess A
    expect((await other.get(`${base(w.messB)}/students/${asha}/whatsapp`)).status).toBe(404);
    expect((await other.post(`${base(w.messB)}/students/${asha}/whatsapp/invite`)).status).toBe(404);
    expect((await other.get(`${base(w.messB)}/whatsapp/messages`)).body.messages).toEqual([]);
    // A staff member is not a student here.
    expect((await boss().get(`${base()}/students/${w.kitchenMemberId}/whatsapp`)).status).toBe(404);

    const list = await boss().get(`${base()}/whatsapp/messages?status=QUEUED`);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ deliveryEnabled: false, summary: { QUEUED: 1, SENT: 0 }, messages: [{ studentName: "Asha", kind: "OPT_IN_CONFIRMED", status: "QUEUED" }] });
    const detail = await boss().get(`${base()}/students/${asha}/whatsapp`);
    for (const body of [list.body, detail.body]) expect(JSON.stringify(body)).not.toContain("9876500041");
    expect((await boss().get(`${base()}/whatsapp/messages?status=problems`)).body.messages).toEqual([]);
  });
});
