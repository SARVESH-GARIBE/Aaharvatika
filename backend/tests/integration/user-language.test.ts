import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Interface language is per person: default English, changed only by that person, kept across logins and devices. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

const me = async (p: typeof w.boss) => (await as(w.server, p).get("/api/v1/auth/me")).body;
const set = (p: typeof w.boss, language: unknown) => as(w.server, p).put("/api/v1/auth/language", { language });

describe("interface language", () => {
  it("is English for every existing and new account", async () => {
    expect((await me(w.boss)).language).toBe("en");
    expect((await me(w.kitchen)).language).toBe("en");
  });

  it("can be changed to Marathi or Hindi and back, and /auth/me reports it", async () => {
    for (const language of ["mr", "hi", "en"]) {
      const res = await set(w.boss, language);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ language });
      expect((await me(w.boss)).language).toBe(language);
    }
  });

  it("is kept after logout and login, which is also what another device sees", async () => {
    await set(w.boss, "mr");
    const login = await request(w.server).post("/api/v1/auth/login").send({ email: w.boss.email, password: "correct horse battery" });
    expect(login.status).toBe(200);
    expect(login.body.language).toBe("mr");
    const cookie = ((login.headers["set-cookie"] as unknown as string[])[0] ?? "").split(";")[0] ?? "";
    expect((await request(w.server).get("/api/v1/auth/me").set("Cookie", cookie)).body.language).toBe("mr");
  });

  it("two people of the same mess choose independently, and one cannot change the other's", async () => {
    const second = await prisma.user.findUniqueOrThrow({ where: { id: w.kitchen.id } });
    expect(second).toBeTruthy();
    await set(w.boss, "mr");
    await set(w.kitchen, "hi");
    expect((await me(w.boss)).language).toBe("mr");
    expect((await me(w.kitchen)).language).toBe("hi");
    // The route takes no user id: it can only ever change the caller.
    const sneaky = await as(w.server, w.boss).put("/api/v1/auth/language", { language: "en", userId: w.kitchen.id });
    expect(sneaky.status).toBe(200);
    expect((await me(w.kitchen)).language).toBe("hi");
  });

  it("refuses an unsupported language and a signed-out caller; the database refuses it too", async () => {
    expect((await set(w.boss, "fr")).status).toBe(400);
    expect((await set(w.boss, "")).status).toBe(400);
    expect((await request(w.server).put("/api/v1/auth/language").send({ language: "mr" })).status).toBe(401);
    expect((await me(w.boss)).language).toBe("en");
    await expect(prisma.$executeRaw`UPDATE users SET language = 'fr' WHERE id = ${w.boss.id}::uuid`).rejects.toThrow();
  });

  it("is audited once per real change, with no other content", async () => {
    await set(w.boss, "mr");
    await set(w.boss, "mr");
    const rows = await prisma.auditLog.findMany({ where: { action: "auth.language_changed", actorUserId: w.boss.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toEqual({ from: "en", to: "mr" });
  });
});
