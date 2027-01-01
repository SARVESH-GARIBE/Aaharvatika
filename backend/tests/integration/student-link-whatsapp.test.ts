import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createDashboardLinkService } from "../../src/modules/student-access/dashboard-link.service.js";
import { createStudentSessionService } from "../../src/modules/student-access/student-session.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider, type OutboundMessage } from "../../src/modules/whatsapp/provider.js";
import { passCaption } from "../../src/modules/whatsapp/meta-provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, at, buildWorld, day, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The personal dashboard link on a tiffin student's WhatsApp meal-pass message. It is made at SEND time by the
 * dispatcher, for the membership of the row being sent, so each student gets their own link and the mess that owns the
 * row is the mess that owns the link. The queue row never holds it.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BASE = "https://app.example.test";
const RAVI = "+919876500001";
const PRIYA = "+919876500002";
let w: World;
let mock: MockWhatsAppProvider;
let D: string;
let seq = 0;
type Pass = Extract<OutboundMessage, { kind: "MEAL_PASS" }>;

const links = () => createDashboardLinkService(prisma, { sessions: createStudentSessionService(prisma), appBaseUrl: BASE });
const dispatch = (t: Date, withLinks = true) => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock: () => t }), { clock: () => t }, withLinks ? links() : null).run();
async function passFor(t: Date, phone: string, withLinks = true): Promise<Pass> {
  await createWhatsAppService(prisma, { clock: () => t }).handleInbound({ providerMessageId: `wamid.${++seq}`, from: phone, text: "PASS" });
  await dispatch(t, withLinks);
  const sent = mock.sent.at(-1) as OutboundMessage;
  expect(sent.kind).toBe("MEAL_PASS");
  return sent as Pass;
}

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  D = day(w.m(0), 10);
  await publishRange(w, D, D);
  for (const id of [w.ravi, w.priya]) {
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/billing/subscriptions`, { memberId: id, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 60_000);

describe("the link on a student's WhatsApp message", () => {
  it("is made for exactly the student the message is for, in the mess that owns the row", async () => {
    const t = at(D, "12:15");
    const ravi = await passFor(t, RAVI);
    const priya = await passFor(t, PRIYA);
    expect(ravi.dashboardUrl).toMatch(new RegExp(`^${BASE}/s#dl_[A-Za-z0-9_-]{43}$`));
    expect(priya.dashboardUrl).toMatch(/\/s#dl_/);
    expect(priya.dashboardUrl).not.toBe(ravi.dashboardUrl);
    const rows = await prisma.studentDashboardLink.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.memberId, r.messId])).toEqual([[w.ravi, w.messA], [w.priya, w.messA]]);

    // Each link opens its own student's dashboard, and nobody else's.
    const app = buildTestApp({ prisma, config: { appBaseUrl: BASE } }).app;
    const open = async (url: string) => {
      const res = await request(app).post("/api/v1/student-access/link").send({ token: url.split("#")[1] });
      expect(res.status).toBe(200);
      const me = await request(app).get("/api/v1/student/me").set("Cookie", (res.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!);
      return me.body.memberships.map((m: { membershipId: string }) => m.membershipId);
    };
    expect(await open(ravi.dashboardUrl!)).toEqual([w.ravi]);
    expect(await open(priya.dashboardUrl!)).toEqual([w.priya]);
  });

  it("is never stored in the message queue, and appears in the caption only when there is one", async () => {
    const t = at(D, "12:15");
    const pass = await passFor(t, RAVI);
    const queue = JSON.stringify(await prisma.whatsAppMessage.findMany());
    expect(queue).not.toContain(pass.dashboardUrl!.split("#")[1]);
    expect(queue).not.toContain(pass.token);
    expect(passCaption(pass)).toContain(`Your personal dashboard (opens once): ${pass.dashboardUrl}`);
    expect(passCaption({ ...pass, dashboardUrl: undefined as unknown as string })).not.toContain("dashboard");
  });

  it("is left out when links are off, so the existing message is unchanged", async () => {
    const pass = await passFor(at(D, "12:15"), RAVI, false);
    expect(pass.dashboardUrl).toBeUndefined();
    expect(await prisma.studentDashboardLink.count()).toBe(0);
  });
});
