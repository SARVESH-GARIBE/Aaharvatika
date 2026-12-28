import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMetaProvider } from "../../src/modules/whatsapp/meta-provider.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { connectNumber } from "../helpers/whatsapp-connection.js";
import { accepted, fakeFetch } from "../helpers/fake-fetch.js";

/**
 * The whole LINK flow through the real app's wiring: a code made by the signed-in messwala in the dashboard, sent back
 * through the signed Meta webhook, then a question, answered by the owner queue through the Meta provider on a fake
 * `fetch`. Nothing is sent to Meta.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const APP_SECRET = "test-app-secret-0123456789abcdef";
const PHONE_ID = "1234567890";
const OWNER = "+919876500101";

let w: World;
let hook: ReturnType<typeof buildTestApp>;
let seq = 0;

const webhook = (from: string, body: string, secret = APP_SECRET) => {
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "waba-1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID }, messages: [{ id: `wamid.FLOW-${++seq}`, from: from.slice(1), timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }] } }] }],
  });
  return request(hook.app)
    .post("/api/v1/whatsapp/webhook")
    .set("Content-Type", "application/json")
    .set("X-Hub-Signature-256", `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`)
    .send(raw);
};

beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  await connectNumber(prisma, w.messA, PHONE_ID, w.boss.id);
  hook = buildTestApp({ prisma, config: { whatsappDeliveryEnabled: true, whatsappWebhook: { appSecret: APP_SECRET, verifyToken: "test-verify-token-0123456789" } } });
}, 60_000);

describe("dashboard code → webhook → answer", () => {
  it("links the messwala's number and answers it, in the owner queue only", async () => {
    const boss = () => as(w.server, w.boss);
    const made = await boss().post("/api/v1/whatsapp/owner-link/code");
    expect(made.status, JSON.stringify(made.body)).toBe(201);

    // A wrongly signed delivery changes nothing.
    expect((await webhook(OWNER, made.body.instruction as string, "wrong-secret")).status).toBe(401);
    expect(await prisma.whatsAppOwnerLink.count()).toBe(0);

    expect((await webhook(OWNER, made.body.instruction as string)).status).toBe(200);
    expect((await boss().get("/api/v1/whatsapp/owner-link")).body).toMatchObject({ linked: true });
    expect((await webhook(OWNER, "TODAY")).status).toBe(200);

    const meta = fakeFetch(accepted("wamid.OUT-1"), accepted("wamid.OUT-2"));
    const provider = createMetaProvider({ accessToken: "EAAG-test-access-token-0123456789abcdef", phoneNumberId: PHONE_ID, apiVersion: "v23.0", templateLanguage: "en", templates: {}, fetch: meta.fetch });
    const studentBefore = await prisma.whatsAppMessage.count();
    expect(await createOwnerDispatcher(prisma, provider).run()).toMatchObject({ sent: 2, failed: 0 });
    expect(meta.calls).toHaveLength(2);
    expect(await prisma.whatsAppOwnerMessage.findMany({ orderBy: { createdAt: "asc" }, select: { topic: true, status: true } })).toEqual([
      { topic: "LINKED", status: "SENT" },
      { topic: "TODAY", status: "SENT" },
    ]);
    expect(await prisma.whatsAppMessage.count()).toBe(studentBefore);
  });
});
