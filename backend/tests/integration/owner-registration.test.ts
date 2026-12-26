import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma } from "../helpers/db.js";

/** A new messwala registers (no email provider: no code, no approval), creates a mess, and can then sign in. Synthetic data only. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const { app } = buildTestApp({ prisma });
const email = `owner-${Date.now()}@registration-test.invalid`;
const PASSWORD = "A-long-synthetic-passphrase-1";

describe("owner registration", () => {
  it("says no code is needed when no email provider is configured", async () => {
    expect((await request(app).get("/api/v1/auth/config")).body).toEqual({ emailVerificationRequired: false });
  });

  it("refuses bad details with the field that is wrong, not as a wrong password", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({ name: "", email: "not-an-email", password: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["email", "name", "password"]);
  });

  it("creates the user, the mess and the MESSWALA membership, signs in, and the new owner can log in again", async () => {
    const agent = request.agent(app);
    const made = await agent.post("/api/v1/auth/register").send({ name: "Synthetic Owner", email, password: PASSWORD });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.memberships).toEqual([]); // an account first; the mess comes next

    const mess = await agent.post("/api/v1/messes").send({ name: "Synthetic Test Mess" });
    expect(mess.status, JSON.stringify(mess.body)).toBe(201);

    const me = await agent.get("/api/v1/auth/me");
    expect(me.body.memberships).toEqual([expect.objectContaining({ messName: "Synthetic Test Mess", role: "MESSWALA" })]);
    expect(me.body.memberships[0].messStatus).toBe("ACTIVE"); // no approval step

    // Stored for real, and a fresh login (new session) works with the same password.
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    expect(user).not.toBeNull();
    expect(await prisma.messMember.count({ where: { userId: user!.id, role: "MESSWALA" } })).toBe(1);
    const login = await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.memberships[0].role).toBe("MESSWALA");
  });

  it("a wrong password is still a wrong password, and a repeated email is reported as taken", async () => {
    expect((await request(app).post("/api/v1/auth/login").send({ email, password: "not-the-password-1" })).body.error.code).toBe("INVALID_CREDENTIALS");
    const again = await request(app).post("/api/v1/auth/register").send({ name: "Someone Else", email, password: PASSWORD });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("a mess needs a name, and needs a signed-in user", async () => {
    expect((await request(app).post("/api/v1/messes").send({ name: "No Session Mess" })).status).toBe(401);
    const agent = request.agent(app);
    await agent.post("/api/v1/auth/login").send({ email, password: PASSWORD });
    expect((await agent.post("/api/v1/messes").send({ name: "" })).status).toBe(400);
  });
});
