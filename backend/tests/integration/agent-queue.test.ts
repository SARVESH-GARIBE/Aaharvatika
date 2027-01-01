import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { OWNER_AGENT, STUDENT_AGENT } from "../../src/modules/agents/agent-config.js";
import { AGENT_LEASE_MS, AGENT_LIMITS, createAgentQueue, purgeOldAgentData, redact, type AgentLimits } from "../../src/modules/agents/agent-queue.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, WhatsAppSendError, type MockWhatsAppProvider, type WhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel, type Script } from "../helpers/fake-model.js";
import { connectNumber } from "../helpers/whatsapp-connection.js";

/**
 * The agents behind the webhook: queue, memory, limits, switches and delivery, on the real test database with a scripted
 * model and the mock WhatsApp provider. World: mess A (boss; Ravi, Priya), mess B (bossB; Bina).
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009";
const BOSS = "+919876500100";
const SECRET = "a-test-app-secret-of-32-characters!";

let w: World;
let seq = 0;
let now: number;
beforeEach(async () => {
  w = await buildWorld(prisma);
  await prisma.whatsAppOwnerLink.create({ data: { userId: w.boss.id, phone: BOSS } });
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
  now = Date.now();
}, 60_000);

/** Picks the function a sensible model would for these test messages. */
const sensible: Script = ({ message }) =>
  call(/owe|money/i.test(message) ? "my_dues" : /eat|food|cook/i.test(message) ? "my_menu" : "reply_greeting");

function setup(script: Script = sensible, options: { limits?: Partial<AgentLimits>; off?: boolean; provider?: WhatsAppProvider } = {}) {
  const fake = fakeModel(script);
  const queue = createAgentQueue(prisma, { model: options.off ? null : fake.model, limits: { ...AGENT_LIMITS, ...options.limits }, clock: () => new Date(now) });
  const router = createInboundRouter(createOwnerService(prisma), createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
  const mock = createMockProvider();
  const say = (from: string, text: string, messId = w.messA, id = `wamid.q.${++seq}`) =>
    router.handleInbound({ providerMessageId: id, from, text, messId }) as Promise<{ outcome: string }>;
  const run = (provider: WhatsAppProvider = options.provider ?? mock) => queue.run(provider);
  return { ...fake, queue, mock, say, run };
}
const texts = (mock: MockWhatsAppProvider) => mock.sent.map((m) => ("text" in m ? m.text : m.kind));
const jobs = () => prisma.agentJob.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const turns = () => prisma.conversationTurn.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const later = (ms: number) => (now += ms);

describe("queue", () => {
  it("records a job without calling the model, then answers once from live data and keeps no text", async () => {
    const { say, run, mock, requests, queue } = setup();
    expect(await say(RAVI, "how much money is pending from me")).toEqual({ outcome: "AGENT_QUEUED" });
    expect(requests).toEqual([]);
    expect(await jobs()).toMatchObject([{ status: "PENDING", role: "STUDENT", messId: w.messA }]);

    expect(await run()).toMatchObject({ sent: 1 });
    expect(mock.sent).toMatchObject([{ kind: "STUDENT_INFO", to: RAVI }]);
    expect(texts(mock)[0]).toContain("Annapurna Mess");
    expect(await jobs()).toMatchObject([{ status: "COMPLETED", delivery: "SENT", message: null, plan: null, attempts: 1 }]);
    expect(await run()).toMatchObject({ sent: 0 });
    expect(mock.sent).toHaveLength(1);

    const [job] = await jobs();
    expect(await queue.knows(job!.providerMessageId!)).toBe(true);
    expect(await queue.recordStatus({ providerMessageId: job!.providerMessageId!, status: "READ", at: new Date() })).toBe(true);
    expect(await queue.recordStatus({ providerMessageId: job!.providerMessageId!, status: "DELIVERED", at: new Date() })).toBe(false);
  });

  it("handles a redelivered message once, even simultaneously", async () => {
    const { say, run, mock } = setup();
    const both = await Promise.all([say(RAVI, "what will we eat", w.messA, "wamid.dup"), say(RAVI, "what will we eat", w.messA, "wamid.dup")]);
    expect(both.map((r) => r.outcome).sort()).toEqual(["AGENT_QUEUED", "DUPLICATE"]);
    await run();
    expect((await say(RAVI, "what will we eat", w.messA, "wamid.dup")).outcome).toBe("DUPLICATE");
    await Promise.all([run(), run()]);
    expect(mock.sent).toHaveLength(1);
  });

  it("answers one person in order, and two messes side by side without mixing", async () => {
    const { say, run, mock, requests } = setup();
    await say(RAVI, "what will we eat today");
    later(10);
    await say(RAVI, "how much money do you need from me");
    await say(BINA, "what food is there", w.messB);
    await Promise.all([run(), run()]);
    const toRavi = mock.sent.filter((m) => m.to === RAVI).map((m) => ("text" in m ? m.text : ""));
    expect(toRavi[0]).toMatch(/menu|Lunch/i);
    expect(toRavi).toHaveLength(2);
    expect(toRavi.join()).not.toContain("Bhojan");
    const toBina = mock.sent.filter((m) => m.to === BINA);
    expect(toBina).toHaveLength(1);
    expect(JSON.stringify(toBina)).toContain("Bhojan");
    expect(JSON.stringify(toBina)).not.toContain("Annapurna");
    // Ravi's second request carried his first message; Bina's carried nobody's.
    expect(requests.find((r) => r.message.includes("money"))!.history).toEqual([{ message: "what will we eat today", tools: ["my_menu"] }]);
    expect(requests.find((r) => r.message === "what food is there")!.history).toEqual([]);
  });

  it("retries a failing or slow model, then says it could not answer, once", async () => {
    let fail = true;
    const { say, run, mock } = setup(() => {
      if (fail) throw new Error("timeout");
      return call("my_dues");
    });
    await say(RAVI, "money please");
    expect(await run()).toMatchObject({ retried: 1, sent: 0 });
    expect(await jobs()).toMatchObject([{ status: "PENDING", attempts: 1, lastError: "MODEL_FAILED" }]);
    fail = false;
    expect(await run()).toMatchObject({ sent: 0 }); // not due yet
    later(3_600_000);
    expect(await run()).toMatchObject({ sent: 1 });
    expect(await jobs()).toMatchObject([{ status: "COMPLETED", attempts: 2 }]);

    fail = true;
    await say(RAVI, "money again");
    for (let i = 0; i < 3; i++) {
      await run();
      later(3_600_000);
    }
    await run();
    expect(texts(mock)[1]).toBe(STUDENT_AGENT.replies.unavailable);
    expect(mock.sent).toHaveLength(2);
    expect((await jobs())[1]).toMatchObject({ status: "FAILED", attempts: 3, lastError: "MODEL_FAILED", message: null });
  });

  it("retries a refused send without asking the model again; never resends one that may have gone", async () => {
    const mock = createMockProvider();
    let error: Error | null = new WhatsAppSendError("RATE_LIMITED", true);
    const provider: WhatsAppProvider = { name: "mock", enabled: true, send: async (m, k) => (error ? Promise.reject(error) : mock.send(m, k)) };
    const { say, run, requests } = setup(sensible, { provider });
    await say(RAVI, "money please");
    expect(await run()).toMatchObject({ retried: 1 });
    error = null;
    later(3_600_000);
    expect(await run()).toMatchObject({ sent: 1 });
    expect(requests).toHaveLength(1);

    error = new Error("socket hang up");
    await say(RAVI, "money once more");
    expect(await run()).toMatchObject({ uncertain: 1, failed: 0 });
    error = null;
    later(3_600_000);
    await run();
    expect(mock.sent).toHaveLength(1);
    expect((await jobs())[1]).toMatchObject({ status: "UNCERTAIN", lastError: "SEND_UNCONFIRMED" });
  });

  it("recovers from a dead worker: retries before a send began, not after", async () => {
    const { say, run, mock } = setup();
    // A worker that claims, then dies: the model call never returns.
    const dead = createAgentQueue(prisma, { model: fakeModel(() => new Promise(() => {})).model, timeoutMs: 3_600_000, clock: () => new Date(now) });
    await say(RAVI, "money please");
    void dead.run(createMockProvider());
    await new Promise((r) => setTimeout(r, 300));
    expect(await jobs()).toMatchObject([{ status: "PROCESSING", attempts: 1 }]);
    await run();
    expect(mock.sent).toHaveLength(0); // still leased
    later(AGENT_LEASE_MS + 1_000);
    expect(await run()).toMatchObject({ sent: 1 });
    expect(await jobs()).toMatchObject([{ status: "COMPLETED", attempts: 2 }]);

    // This one dies while the provider has the message.
    const stuck: WhatsAppProvider = { name: "mock", enabled: true, send: () => new Promise(() => {}) };
    await say(RAVI, "money again");
    void createAgentQueue(prisma, { model: fakeModel(sensible).model, clock: () => new Date(now) }).run(stuck);
    await new Promise((r) => setTimeout(r, 500));
    later(AGENT_LEASE_MS + 1_000);
    await run();
    expect(mock.sent).toHaveLength(1);
    expect((await jobs())[1]).toMatchObject({ status: "UNCERTAIN", lastError: "SEND_UNCONFIRMED", message: null });
  });

  it("drops a reply that is too old for WhatsApp", async () => {
    const { say, run, mock } = setup();
    await say(RAVI, "money please");
    later(24 * 3_600_000);
    expect(await run()).toMatchObject({ cancelled: 1 });
    expect(mock.sent).toEqual([]);
  });
});

describe("switches", () => {
  it("does nothing with the server switch off or the mess switch off; keywords still work", async () => {
    const off = setup(sensible, { off: true });
    expect((await off.say(RAVI, "how much money is pending from me")).outcome).toBe("HELP_FALLBACK");
    expect((await off.say(RAVI, "DUES")).outcome).toBe("INFO_QUEUED");

    const on = setup();
    await prisma.mess.update({ where: { id: w.messA }, data: { assistantEnabled: false } });
    expect((await on.say(PRIYA, "how much money is pending from me")).outcome).toBe("HELP_FALLBACK");
    expect((await on.say(PRIYA, "MENU")).outcome).toBe("INFO_QUEUED");
    expect((await on.say(BOSS, "how are we doing")).outcome).toBe("HELP_QUEUED");
    expect((await on.say(BINA, "money please", w.messB)).outcome).toBe("AGENT_QUEUED"); // the other mess is unaffected
    expect(await jobs()).toHaveLength(1);
    expect(on.requests).toEqual([]);
  });

  it("cancels what was queued when switched off before it ran", async () => {
    const { say, run, mock, requests } = setup();
    await say(RAVI, "money please");
    await prisma.mess.update({ where: { id: w.messA }, data: { assistantEnabled: false } });
    expect(await run()).toMatchObject({ cancelled: 1 });
    expect([mock.sent, requests]).toEqual([[], []]);
    expect(await jobs()).toMatchObject([{ status: "CANCELLED", lastError: "DISABLED", message: null }]);
  });

  it("can be turned on by the messwala only, and is off for a new mess", async () => {
    await prisma.mess.updateMany({ data: { assistantEnabled: false } });
    const url = `/api/v1/messes/${w.messA}/whatsapp-agent`;
    const app = buildTestApp({ prisma, agentModel: fakeModel(sensible).model, config: { whatsappDeliveryEnabled: true } }).app; // a mess with a connected number
    expect((await as(app, w.boss).get(url)).body).toMatchObject({ enabled: false, available: true, connected: true, limits: { perMessPerDay: 300 }, today: { messages: 0, tokens: 0 } });
    for (const who of [w.kitchen, w.bossB]) expect((await as(app, who).put(url, { enabled: true })).status).toBeGreaterThanOrEqual(403);
    expect((await as(app, w.boss).put(url, { enabled: true, messId: w.messB })).status).toBe(400);
    expect((await as(app, w.boss).put(url, { enabled: true })).body).toMatchObject({ enabled: true, available: true });
    expect(await prisma.mess.findMany({ where: { assistantEnabled: true }, select: { id: true } })).toEqual([{ id: w.messA }]);
    expect((await as(w.server, w.boss).get(url)).body).toMatchObject({ enabled: true, available: false });
  });

  it("cannot be turned on until the mess has a WhatsApp Business connection, but can always be turned off", async () => {
    await prisma.mess.updateMany({ data: { assistantEnabled: false } });
    const url = `/api/v1/messes/${w.messA}/whatsapp-agent`;
    const notConnected = buildTestApp({ prisma, agentModel: fakeModel(sensible).model }).app;
    expect((await as(notConnected, w.boss).get(url)).body).toMatchObject({ enabled: false, connected: false });
    const refused = await as(notConnected, w.boss).put(url, { enabled: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("WHATSAPP_NOT_CONNECTED");
    expect(await prisma.mess.findUniqueOrThrow({ where: { id: w.messA }, select: { assistantEnabled: true } })).toEqual({ assistantEnabled: false });
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.agent_switched" } })).toBe(0);
    // Already on (it was connected earlier, then the number went away): turning it OFF is never blocked.
    await prisma.mess.update({ where: { id: w.messA }, data: { assistantEnabled: true } });
    expect((await as(notConnected, w.boss).put(url, { enabled: false })).body).toMatchObject({ enabled: false, connected: false });
  });
});

describe("routing", () => {
  it("leaves every keyword to the keyword assistants", async () => {
    const { say, requests } = setup();
    for (const text of ["MENU", "TIMINGS", "DUES", "PLAN", "HELP", "PASS", "JOIN ABCD-EFGH"]) expect((await say(RAVI, text)).outcome, text).not.toBe("AGENT_QUEUED");
    for (const text of ["TODAY", "DUES", "MENU", "YES 123456", "UNLINK"]) expect((await say(BOSS, text)).outcome, text).not.toBe("AGENT_QUEUED");
    expect((await say("+919999999999", "what will we eat")).outcome).not.toBe("AGENT_QUEUED");
    expect((await say(RAVI, "what will we eat", w.messB)).outcome).not.toBe("AGENT_QUEUED");
    expect(await jobs()).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("gives free text from a number that is both owner and student to the owner agent", async () => {
    await prisma.whatsAppOwnerLink.updateMany({ where: { phone: BOSS }, data: { phone: RAVI } });
    const { say, run, mock } = setup(() => call("pending_dues"));
    await say(RAVI, "who has not paid us yet");
    await run();
    expect(await jobs()).toMatchObject([{ role: "MESSWALA" }]);
    expect(mock.sent).toMatchObject([{ kind: "OWNER_INFO", to: RAVI }]);
    expect((await say(RAVI, "PASS")).outcome).not.toBe("AGENT_QUEUED");
  });

  it("works through the signed webhook, which answers before any model call", async () => {
    await connectNumber(prisma, w.messA, "100001", w.boss.id);
    const fake = fakeModel(sensible);
    const app = buildTestApp({ prisma, agentModel: fake.model, config: { whatsappWebhook: { appSecret: SECRET, verifyToken: "a-test-verify-token" } } }).app;
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: "100001" }, messages: [{ id: "wamid.web", from: RAVI.slice(1), type: "text", text: { body: "what will we eat" } }] } }] }] });
    const deliver = () => request(app).post("/api/v1/whatsapp/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`).send(body);
    expect((await deliver()).status).toBe(200);
    expect((await deliver()).status).toBe(200);
    expect(fake.requests).toEqual([]);
    expect(await jobs()).toMatchObject([{ status: "PENDING" }]);
  });
});

describe("memory", () => {
  it("is kept apart by mess, person and role, holds no results, and nothing from the database reaches the model", async () => {
    const { say, run, requests } = setup(({ message }) => call(/owner/.test(message) ? "pending_dues" : "my_dues"));
    await say(RAVI, "ravi money, my number is 98765 43210 and mail me@x.in");
    await say(BINA, "bina money", w.messB);
    await say(BOSS, "owner question one");
    await run();
    later(1_000);
    await say(RAVI, "ravi money again");
    await say(BOSS, "owner question two");
    await run();

    const stored = await turns();
    expect(stored.map((t) => [t.role, t.message, t.tools])).toContainEqual(["STUDENT", "ravi money, my number is [number] and mail [email]", ["my_dues"]]);
    expect(JSON.stringify(stored)).not.toMatch(/₹|Annapurna|Bhojan|Ravi Kumar|98765/);
    const history = (m: string) => requests.find((r) => r.message === m)!.history!.map((h) => h.message);
    expect(history("ravi money again")).toEqual(["ravi money, my number is [number] and mail [email]"]);
    expect(history("owner question two")).toEqual(["owner question one"]);
    for (const request of requests) expect(JSON.stringify(request)).not.toMatch(/₹|Annapurna|Bhojan|Priya|98765/);
    expect(redact("call +91 98765-43210 at 9")).toBe("call [number] at 9");
  });

  async function talk() {
    const s = setup(() => call("my_dues"));
    await s.say(RAVI, "money one");
    await s.say(PRIYA, "money two");
    await s.say(BOSS, "owner words");
    await s.run();
    later(1_000);
    await s.say(RAVI, "money queued"); // still waiting
    expect(await turns()).toHaveLength(3);
    return s;
  }
  const left = async () => (await turns()).map((t) => t.message).sort();

  it("is deleted by STOP, with anything queued", async () => {
    const s = await talk();
    await s.say(RAVI, "STOP");
    expect(await left()).toEqual(["money two", "owner words"]);
    expect((await jobs()).filter((j) => j.status === "CANCELLED")).toMatchObject([{ message: null }]);
    await s.run();
    expect(s.mock.sent.filter((m) => m.to === RAVI)).toHaveLength(1);
  });

  it("is deleted when a student is removed or an owner unlinked", async () => {
    await talk();
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect(await left()).toEqual(["money two", "owner words"]);
    await prisma.whatsAppOwnerLink.updateMany({ where: { phone: BOSS }, data: { revokedAt: new Date() } });
    expect(await left()).toEqual(["money two"]);
    await prisma.user.update({ where: { phone: PRIYA }, data: { status: "DISABLED" } });
    expect(await left()).toEqual([]);
  });

  it("is not saved for a job cancelled while the model was thinking", async () => {
    const { say, run, mock } = setup(async () => {
      await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappOptedOutAt: new Date() } });
      return call("my_dues");
    });
    await say(RAVI, "money please");
    await run();
    expect(mock.sent).toEqual([]);
    expect(await turns()).toEqual([]);
    expect(await jobs()).toMatchObject([{ status: "CANCELLED" }]);
  });

  it("expires after 30 days", async () => {
    const { say, run } = setup();
    await say(RAVI, "money old");
    await run();
    expect(await purgeOldAgentData(prisma, new Date(now + 29 * 86_400_000))).toEqual({ turns: 0, jobs: 0 });
    expect(await purgeOldAgentData(prisma, new Date(now + 31 * 86_400_000))).toEqual({ turns: 1, jobs: 1 });
  });
});

describe("limits", () => {
  it("limits one sender per minute and per day, then the keyword reply takes over", async () => {
    const { say } = setup(sensible, { limits: { perSenderPerMinute: 2, perSenderPerDay: 3 } });
    expect((await say(RAVI, "money 1")).outcome).toBe("AGENT_QUEUED");
    expect((await say(RAVI, "money 2")).outcome).toBe("AGENT_QUEUED");
    expect((await say(RAVI, "money 3")).outcome).toBe("HELP_FALLBACK");
    expect((await say(PRIYA, "money 1")).outcome).toBe("AGENT_QUEUED");
    later(61_000);
    expect((await say(RAVI, "money 4")).outcome).toBe("AGENT_QUEUED");
    later(61_000);
    expect((await say(RAVI, "money 5")).outcome).not.toBe("AGENT_QUEUED");
  });

  it("limits a whole mess, holds under simultaneous messages, and leaves other messes alone", async () => {
    const { say } = setup(sensible, { limits: { perMessPerDay: 2 } });
    const results = await Promise.all([say(RAVI, "money a"), say(PRIYA, "money b"), say(BOSS, "how are we doing"), say(RAVI, "money c")]);
    expect(results[2]!.outcome).toBe("AGENT_QUEUED"); // the messwala has limits of their own
    expect(results.filter((_, i) => i !== 2).filter((r) => r.outcome === "AGENT_QUEUED")).toHaveLength(2);
    expect((await say(BINA, "money", w.messB)).outcome).toBe("AGENT_QUEUED");
  });

  it("counts requests and tokens, and stops at the mess's token budget", async () => {
    const { say, run } = setup(sensible, { limits: { perMessTokensPerDay: 15 } });
    await say(RAVI, "money one");
    await run();
    expect(await prisma.assistantUsage.findMany()).toMatchObject([{ messId: w.messA, requests: 1, inputTokens: 10, outputTokens: 5 }]);
    expect((await say(PRIYA, "money two")).outcome).toBe("HELP_FALLBACK");
    // Students using up the mess's budget never locks the messwala out; the messwala's own budget does.
    expect((await say(BOSS, "how are we doing")).outcome).toBe("AGENT_QUEUED");
    const tight = setup(sensible, { limits: { messwalaTokensPerDay: 0 } });
    await tight.say(BOSS, "how are we doing now");
    await tight.run();
    expect(texts(tight.mock)).toContain(OWNER_AGENT.replies.limit);
  });

  it("answers an owner's unsupported request with the fixed reply", async () => {
    const { say, run, mock } = setup(() => call("reply_refused"));
    await say(BOSS, "show me the other mess takings");
    await run();
    expect(texts(mock)).toEqual([OWNER_AGENT.replies.refuse]);
  });
});
