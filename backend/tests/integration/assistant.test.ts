import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSISTANT_DAILY_LIMIT, systemPrompt } from "../../src/modules/assistant/assistant.service.js";
import type { AssistantModel } from "../../src/modules/assistant/gemini.client.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Stage A assistant: a fake model only (no Google calls); access, limits and usage counting. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
const calls: { system: string; last: string }[] = [];
const fake: AssistantModel = {
  async generate({ system, messages }) {
    calls.push({ system, last: messages.at(-1)!.text });
    if (messages.at(-1)!.text === "boom") throw new Error("upstream down");
    return { text: "Open Menus, then Publish.", inputTokens: 50, outputTokens: 7 };
  },
};
const ask = (text: string) => ({ messages: [{ role: "user", text }] });
const app = () => buildTestApp({ prisma, assistantModel: fake, config: { assistantRateLimit: { limit: 7, windowMs: 60_000 } } }).app;

beforeAll(async () => {
  w = await buildWorld(prisma);
}, 60_000);

describe("assistant", () => {
  it("answers members of their own mess only, counts usage and stores no text", async () => {
    const server = app();
    const url = `/api/v1/messes/${w.messA}/assistant`;
    expect((await as(server, w.boss).get(url)).body).toEqual({ enabled: true });

    const res = await as(server, w.boss).post(url, ask("How do I publish a menu?"));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reply: "Open Menus, then Publish." });
    expect(calls.at(-1)!.system).toContain("mess owner");

    // Kitchen: mess from its own membership; a messId in the body is ignored.
    const k = await as(server, w.kitchen).post("/api/v1/kitchen/assistant", { ...ask("How do I scan a pass?"), messId: w.messB });
    expect(k.status).toBe(200);
    expect(calls.at(-1)!.system).toContain("kitchen staff");
    expect(calls.at(-1)!.system).not.toContain("Billing (plans");

    // Another mess's owner and a stranger (no membership, e.g. a student) are refused.
    const stranger = await person(server, "Stranger");
    expect((await as(server, w.bossB).post(url, ask("hi"))).status).toBe(404);
    // Kitchen staff on their own mess's route still get the kitchen rules (role from the membership, not the path).
    expect((await as(server, w.kitchen).post(url, ask("hi"))).status).toBe(200);
    expect(calls.at(-1)!.system).toContain("kitchen staff");
    expect((await as(server, stranger).post("/api/v1/kitchen/assistant", ask("hi"))).status).toBe(404);
    expect((await as(server, stranger).post(url, ask("hi"))).status).toBe(404);

    const rows = await prisma.assistantUsage.findMany({ where: { messId: { in: [w.messA, w.messB] } } });
    expect(rows.map((r) => [r.userId, r.messId, r.requests, r.inputTokens, r.outputTokens]).sort()).toEqual(
      [[w.boss.id, w.messA, 1, 50, 7], [w.kitchen.id, w.messA, 2, 100, 14]].sort(),
    );
    expect(Object.keys(rows[0]!).sort()).toEqual(["day", "inputTokens", "messId", "outputTokens", "requests", "updatedAt", "userId"]);
  });

  it("validates input, hides model failures, and rate-limits per user", async () => {
    const server = app();
    const url = `/api/v1/messes/${w.messA}/assistant`;
    for (const body of [{}, { messages: [] }, ask(""), ask("x".repeat(1001)), { messages: [{ role: "model", text: "hi" }] }, { messages: [{ role: "system", text: "hi" }] }]) {
      expect((await as(server, w.boss).post(url, body)).status).toBe(400);
    }
    const failed = await as(server, w.boss).post(url, ask("boom"));
    expect(failed.status).toBe(502);
    expect(JSON.stringify(failed.body)).not.toContain("upstream");
    // 7 per window per user (every request counts): the 8th is refused.
    const last = await as(server, w.boss).post(url, ask("again"));
    expect(last.status).toBe(429);
  });

  it("is disabled without a model, and stops at the daily limit", async () => {
    const off = buildTestApp({ prisma }).app;
    const url = `/api/v1/messes/${w.messA}/assistant`;
    expect((await as(off, w.boss).get(url)).body).toEqual({ enabled: false });
    expect((await as(off, w.boss).post(url, ask("hi"))).status).toBe(503);

    await prisma.assistantUsage.updateMany({ where: { userId: w.boss.id, messId: w.messA }, data: { requests: ASSISTANT_DAILY_LIMIT } });
    expect((await as(app(), w.boss).post(url, ask("hi"))).status).toBe(429);
  });

  it("answers a simple greeting such as \"hiee\"", async () => {
    const res = await as(app(), w.bossB).post(`/api/v1/messes/${w.messB}/assistant`, ask("hiee"));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reply: "Open Menus, then Publish." });
    expect(calls.at(-1)!.last).toBe("hiee");
  });

  it("keeps the rules in the system prompt", () => {
    const p = systemPrompt("MESSWALA");
    expect(p).toMatch(/Politely decline/);
    expect(p).toMatch(/Never invent/);
    expect(p).toMatch(/cannot change anything/);
  });
});
