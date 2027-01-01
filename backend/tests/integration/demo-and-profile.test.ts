import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_EMAIL, DEMO_MESS_ID } from "../../src/modules/demo/demo-account.js";
import { seedDemoTenant } from "../../src/modules/demo/demo-seed.js";
import { buildTestApp, TEST_CONFIG } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** The public demo account (read-only, its own tenant) and the messwala's own profile and password. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const PASSWORD = "public demo password";
const seed = () => seedDemoTenant(prisma, { password: PASSWORD, passwordHashing: TEST_CONFIG.passwordHashing });
let w: World;
let app: ReturnType<typeof buildTestApp>["app"];
const demo = () => request.agent(app);

beforeAll(async () => {
  w = await buildWorld(prisma);
  await seed();
  app = buildTestApp({ prisma, config: { demoPassword: PASSWORD } }).app;
}, 120_000);

const signIn = async (email = DEMO_EMAIL, password = PASSWORD) => {
  const agent = demo();
  const res = await agent.post("/api/v1/auth/login").send({ email, password });
  return { agent, res };
};

describe("demo account", () => {
  it("is seeded once, with fictional data only, and running it again adds nothing", async () => {
    const count = async () => ({
      members: await prisma.messMember.count({ where: { messId: DEMO_MESS_ID } }),
      items: await prisma.inventoryItem.count({ where: { messId: DEMO_MESS_ID } }),
      marks: await prisma.staffAttendance.count({ where: { messId: DEMO_MESS_ID } }),
      meals: await prisma.publishedMeal.count({ where: { messId: DEMO_MESS_ID } }),
      ledger: await prisma.ledgerEntry.count({ where: { messId: DEMO_MESS_ID } }),
      messages: await prisma.whatsAppMessage.count({ where: { messId: DEMO_MESS_ID } }),
    });
    const first = await count();
    expect(first).toMatchObject({ members: 44, items: 15, marks: 42, ledger: 0, messages: 0 });
    expect(first.meals).toBeGreaterThan(0);
    await seed();
    expect(await count()).toEqual(first);
  }, 120_000);

  it("shows its credentials only while it is switched on", async () => {
    expect((await request(app).get("/api/v1/auth/demo")).body).toEqual({ enabled: true, email: DEMO_EMAIL, password: PASSWORD });
    const off = buildTestApp({ prisma }).app;
    expect((await request(off).get("/api/v1/auth/demo")).body).toEqual({ enabled: false });
    expect((await request(off).post("/api/v1/auth/login").send({ email: DEMO_EMAIL, password: PASSWORD })).status).toBe(401);
  });

  it("reads its own mess but changes nothing and sees no other mess", async () => {
    const { agent, res } = await signIn();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ demo: true, memberships: [{ messId: DEMO_MESS_ID, role: "MESSWALA" }] });
    expect((await agent.get(`/api/v1/messes/${DEMO_MESS_ID}/students`)).body.total).toBe(40);

    expect((await agent.get(`/api/v1/messes/${w.messA}/students`)).status).toBe(403);
    expect((await agent.get(`/API/V1/Messes/${w.messA}/students/`)).status).toBe(403);
    expect((await agent.get("/api/v1/kitchen/today")).status).toBe(403);
    for (const [method, path] of [
      ["post", `/api/v1/messes/${DEMO_MESS_ID}/students`],
      ["put", `/api/v1/messes/${DEMO_MESS_ID}/city`],
      ["post", `/api/v1/messes/${DEMO_MESS_ID}/billing/cycles/open`],
      ["post", "/api/v1/messes"],
      ["post", "/api/v1/auth/password"],
      ["patch", "/api/v1/auth/profile"],
      ["post", "/API/V1/AUTH/REGISTER"],
    ] as const) {
      const blocked = await agent[method](path).send({});
      expect([path, blocked.status, blocked.body.error.code]).toEqual([path, 403, "DEMO_READ_ONLY"]);
    }
    expect((await agent.post("/api/v1/auth/logout").send({})).status).toBe(204);
  });

  it("cannot be given a role in a real mess", async () => {
    const added = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/members`, { email: DEMO_EMAIL, role: "KITCHEN_STAFF" });
    expect([added.status, added.body.error.code]).toEqual([404, "USER_NOT_FOUND"]);
  });
});

describe("profile and password", () => {
  const PASS = "a long enough password";
  const account = async (email: string, role: "MESSWALA" | "KITCHEN_STAFF" | "DELIVERY_PARTNER" | "STUDENT") => {
    const agent = request.agent(app);
    const created = await agent.post("/api/v1/auth/register").send({ email, name: "Asha", password: PASS });
    const userId = created.body.user.id as string;
    const mess = await prisma.mess.create({ data: { name: `Mess of ${email}`, status: "ACTIVE" } });
    await prisma.messMember.create({ data: { messId: mess.id, userId, role, ...(role === "STUDENT" ? { displayName: "Kid" } : {}) } });
    return { agent, userId };
  };

  it("lets every sign-in role read and rename themselves, audited; refuses an account with no staff role", async () => {
    const owner = await account("owner@example.com", "MESSWALA");
    expect((await owner.agent.get("/api/v1/auth/profile")).body).toMatchObject({ name: "Asha", email: "owner@example.com", phone: null });
    expect((await owner.agent.patch("/api/v1/auth/profile").send({ name: "  " })).status).toBe(400);
    const saved = await owner.agent.patch("/api/v1/auth/profile").send({ name: "Asha Rao", email: "other@example.com" });
    expect(saved.body).toMatchObject({ name: "Asha Rao", email: "owner@example.com" });
    expect(await prisma.auditLog.count({ where: { action: "auth.profile_updated", actorUserId: owner.userId } })).toBe(1);

    const cook = await account("cook@example.com", "KITCHEN_STAFF");
    expect((await cook.agent.get("/api/v1/auth/profile")).status).toBe(200);
    expect((await cook.agent.patch("/api/v1/auth/profile").send({ name: "Cook" })).body.name).toBe("Cook");
    const rider = await account("rider@example.com", "DELIVERY_PARTNER");
    expect((await rider.agent.post("/api/v1/auth/password").send({ currentPassword: PASS, newPassword: "another long password" })).status).toBe(204);
    // A student-only record has no sign-in role, so there is no account page to reach.
    const student = await account("kid@example.com", "STUDENT");
    expect((await student.agent.get("/api/v1/auth/profile")).status).toBe(403);
    expect((await student.agent.post("/api/v1/auth/password").send({ currentPassword: PASS, newPassword: "another long password" })).status).toBe(403);
  });

  it("changes the password, signs out other sessions and keeps this one", async () => {
    const owner = await account("pw@example.com", "MESSWALA");
    const other = (await signIn("pw@example.com", PASS)).agent;
    const next = "a different long password";
    const wrong = await owner.agent.post("/api/v1/auth/password").send({ currentPassword: "nope nope nope", newPassword: next });
    expect([wrong.status, wrong.body.error.code]).toEqual([400, "INVALID_PASSWORD"]);
    expect((await owner.agent.post("/api/v1/auth/password").send({ currentPassword: PASS, newPassword: "short" })).status).toBe(400);
    expect((await owner.agent.post("/api/v1/auth/password").send({ currentPassword: PASS, newPassword: next })).status).toBe(204);
    expect((await owner.agent.get("/api/v1/auth/me")).status).toBe(200);
    expect((await other.get("/api/v1/auth/me")).status).toBe(401);
    expect((await signIn("pw@example.com", PASS)).res.status).toBe(401);
    expect((await signIn("pw@example.com", next)).res.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "auth.password_changed", actorUserId: owner.userId } })).toBe(1);
  });
});
