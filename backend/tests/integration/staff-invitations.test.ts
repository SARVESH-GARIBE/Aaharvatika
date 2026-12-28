import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Kitchen-staff invitations, against the real test database. World: mess A (boss; a kitchen account already working
 * there) and mess B (bossB).
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let n = 0;
beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
}, 60_000);

const PHONE = "+919812345678";
const invite = (messId = w.messA, who: Person = w.boss, body: object = { name: "Sunita Rao", phone: PHONE }) => as(w.server, who).post(`/api/v1/messes/${messId}/staff-invitations`, body);
const make = async (messId = w.messA, who: Person = w.boss, phone = PHONE) => {
  const res = await invite(messId, who, { name: "Sunita Rao", phone });
  expect(res.status).toBe(201);
  return res.body as { id: string; token: string; expiresAt: string };
};
const preview = (token: string) => request(w.server).get(`/api/v1/public/staff-invitations/${token}`);
const accept = (token: string, who: Person) => as(w.server, who).post(`/api/v1/staff-invitations/${token}/accept`);
const newcomer = () => person(w.server, `Staff${++n}`);
const roleIn = async (userId: string, messId: string) => (await prisma.messMember.findFirst({ where: { userId, messId }, select: { role: true, deactivatedAt: true } }))?.role ?? null;
const list = async (messId = w.messA, who: Person = w.boss) => (await as(w.server, who).get(`/api/v1/messes/${messId}/staff-invitations`)).body as { items: { id: string; name: string; phoneMasked: string; status: string }[] };
const expire = (id: string) => prisma.staffInvitation.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });

describe("creating and listing", () => {
  it("the messwala gets a link once; the list shows who is waiting without the link or the full phone", async () => {
    const made = await make();
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { items } = await list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: made.id, name: "Sunita Rao", status: "PENDING" });
    const shown = JSON.stringify(items);
    expect(shown).not.toContain(made.token);
    expect(shown).not.toContain("9812345678");
    expect(items[0]!.phoneMasked.endsWith("78")).toBe(true);
  });

  it("stores only a hash of the link, and keeps phone and link out of the audit trail", async () => {
    const made = await make();
    const row = await prisma.staffInvitation.findUniqueOrThrow({ where: { id: made.id } });
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.tokenHash).not.toContain(made.token);
    const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { targetId: made.id } }));
    expect(audit).toContain("staff_invitation.created");
    expect(audit).not.toContain(made.token);
    expect(audit).not.toContain("9812345678");
  });

  it("rejects a bad name or phone", async () => {
    expect((await invite(w.messA, w.boss, { name: "", phone: PHONE })).status).toBe(400);
    expect((await invite(w.messA, w.boss, { name: "Sunita", phone: "12345" })).status).toBe(400);
  });

  it("a new invitation for the same phone replaces the old link", async () => {
    const first = await make();
    const second = await make();
    expect((await preview(first.token)).status).toBe(404);
    expect((await preview(second.token)).status).toBe(200);
    expect((await list()).items).toHaveLength(1);
  });

  it("caps the open invitations of one mess", async () => {
    for (let i = 0; i < 20; i++) await make(w.messA, w.boss, `+9198123${String(40000 + i)}`);
    const over = await invite(w.messA, w.boss, { name: "One too many", phone: "+919812399999" });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("TOO_MANY_INVITATIONS");
  });
});

describe("accepting", () => {
  it("a new account joins as kitchen staff of the inviting mess only, and can then create its own WhatsApp link code", async () => {
    const made = await make();
    const info = await preview(made.token);
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ messName: "Annapurna Mess", inviteeName: "Sunita Rao" });
    expect(Object.keys(info.body).sort()).toEqual(["expiresAt", "inviteeName", "messName", "role"]);

    const staff = await newcomer();
    const res = await accept(made.token, staff);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ messId: w.messA, role: "KITCHEN_STAFF" });
    expect(await roleIn(staff.id, w.messA)).toBe("KITCHEN_STAFF");
    expect(await roleIn(staff.id, w.messB)).toBeNull();

    const me = await as(w.server, staff).get("/api/v1/auth/me");
    expect(me.body.memberships).toEqual([expect.objectContaining({ messId: w.messA, role: "KITCHEN_STAFF" })]);
    expect((await list()).items).toHaveLength(0);
    const code = await as(w.server, staff).post("/api/v1/whatsapp/owner-link/code");
    expect(code.status).toBe(201);
    expect(code.body.instruction).toMatch(/^LINK /);
  });

  it("records who joined, through which invitation", async () => {
    const made = await make();
    const staff = await newcomer();
    await accept(made.token, staff);
    const row = await prisma.staffInvitation.findUniqueOrThrow({ where: { id: made.id } });
    expect(row.acceptedBy).toBe(staff.id);
    expect(row.memberId).not.toBeNull();
    const audit = await prisma.auditLog.findFirst({ where: { action: "member.added", actorUserId: staff.id } });
    expect(JSON.stringify(audit?.metadata)).toContain(made.id);
  });

  it("works once: a second person, or the same person again, is told it was used", async () => {
    const made = await make();
    const first = await newcomer();
    const second = await newcomer();
    expect((await accept(made.token, first)).status).toBe(200);
    for (const who of [second, first]) {
      const res = await accept(made.token, who);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("INVITATION_USED");
    }
    expect((await preview(made.token)).status).toBe(409);
    expect(await roleIn(second.id, w.messA)).toBeNull();
  });

  it("two people accepting at the same moment: exactly one wins", async () => {
    const made = await make();
    const [a, b] = [await newcomer(), await newcomer()];
    const results = await Promise.all([accept(made.token, a), accept(made.token, b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.messMember.count({ where: { messId: w.messA, userId: { in: [a.id, b.id] } } })).toBe(1);
  });

  it("needs a signed-in account", async () => {
    const made = await make();
    const res = await request(w.server).post(`/api/v1/staff-invitations/${made.token}/accept`).send({});
    expect(res.status).toBe(401);
    expect((await prisma.staffInvitation.findUniqueOrThrow({ where: { id: made.id } })).acceptedAt).toBeNull();
  });
});

describe("expired, invalid and revoked links", () => {
  it("an expired invitation can be neither previewed nor accepted", async () => {
    const made = await make();
    await expire(made.id);
    const staff = await newcomer();
    expect((await preview(made.token)).status).toBe(410);
    const res = await accept(made.token, staff);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("INVITATION_EXPIRED");
    expect(await roleIn(staff.id, w.messA)).toBeNull();
    expect((await list()).items[0]).toMatchObject({ id: made.id, status: "EXPIRED" });
  });

  it("an unknown or malformed link is just 'not valid'", async () => {
    const staff = await newcomer();
    for (const token of ["x", "a".repeat(43), "../../etc/passwd"]) {
      expect((await preview(token)).status).toBe(404);
      expect((await accept(token, staff)).status).toBe(404);
    }
  });

  it("a revoked invitation stops working at once", async () => {
    const made = await make();
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/staff-invitations/${made.id}/revoke`);
    expect(res.status).toBe(204);
    const staff = await newcomer();
    expect((await preview(made.token)).status).toBe(404);
    expect((await accept(made.token, staff)).status).toBe(404);
    expect((await list()).items).toHaveLength(0);
  });

  it("a used invitation cannot be revoked", async () => {
    const made = await make();
    await accept(made.token, await newcomer());
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/staff-invitations/${made.id}/revoke`);
    expect(res.status).toBe(409);
  });
});

describe("existing accounts", () => {
  it("the messwala cannot use their own invitation, and it stays usable", async () => {
    const made = await make();
    const res = await accept(made.token, w.boss);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ALREADY_MEMBER");
    expect(await roleIn(w.boss.id, w.messA)).toBe("MESSWALA");
    expect((await accept(made.token, await newcomer())).status).toBe(200);
  });

  it("an account already working in another kitchen is refused and the invitation stays usable", async () => {
    const made = await make(w.messB, w.bossB);
    const res = await accept(made.token, w.kitchen);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("KITCHEN_MEMBERSHIP_EXISTS");
    expect(await roleIn(w.kitchen.id, w.messB)).toBeNull();
    expect((await prisma.staffInvitation.findUniqueOrThrow({ where: { id: made.id } })).acceptedAt).toBeNull();
  });

  it("a person whose access here was ended is not silently restored", async () => {
    const made = await make();
    const staff = await newcomer();
    await accept(made.token, staff);
    const member = await prisma.messMember.findFirstOrThrow({ where: { userId: staff.id, messId: w.messA } });
    await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/members/${member.id}/deactivate`);
    const again = await make();
    const res = await accept(again.token, staff);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MEMBER_INACTIVE");
  });

  it("an owner of another mess may become kitchen staff here, without gaining anything in either mess", async () => {
    const made = await make();
    expect((await accept(made.token, w.bossB)).status).toBe(200);
    expect(await roleIn(w.bossB.id, w.messA)).toBe("KITCHEN_STAFF");
    expect(await roleIn(w.bossB.id, w.messB)).toBe("MESSWALA");
    expect((await as(w.server, w.bossB).post(`/api/v1/messes/${w.messA}/staff-invitations`, { name: "Someone", phone: "+919812300001" })).status).toBe(403);
  });
});

describe("permissions and tenant isolation", () => {
  it("kitchen staff and strangers can neither list, create nor revoke invitations", async () => {
    const made = await make();
    const stranger = await newcomer();
    for (const who of [w.kitchen, stranger]) {
      const a = as(w.server, who);
      const code = who === w.kitchen ? 403 : 404;
      expect((await a.get(`/api/v1/messes/${w.messA}/staff-invitations`)).status).toBe(code);
      expect((await invite(w.messA, who)).status).toBe(code);
      expect((await a.post(`/api/v1/messes/${w.messA}/staff-invitations/${made.id}/revoke`)).status).toBe(code);
    }
    expect((await prisma.staffInvitation.findUniqueOrThrow({ where: { id: made.id } })).revokedAt).toBeNull();
  });

  it("a newly joined staff member has no messwala access", async () => {
    const made = await make();
    const staff = await newcomer();
    await accept(made.token, staff);
    const a = as(w.server, staff);
    expect((await a.get(`/api/v1/messes/${w.messA}/staff-invitations`)).status).toBe(403);
    expect((await a.get(`/api/v1/messes/${w.messA}/join-requests`)).status).toBe(403);
    expect((await a.post(`/api/v1/messes/${w.messA}/members`, { email: w.kitchen.email, role: "MESSWALA" })).status).toBe(403);
    expect((await a.get(`/api/v1/messes/${w.messB}/members`)).status).toBe(404);
  });

  it("each mess sees and controls only its own invitations", async () => {
    const a = await make(w.messA, w.boss, "+919812300010");
    const b = await make(w.messB, w.bossB, "+919812300011");
    expect((await list(w.messA)).items.map((i) => i.id)).toEqual([a.id]);
    expect((await list(w.messB, w.bossB)).items.map((i) => i.id)).toEqual([b.id]);
    // bossB cannot reach mess A at all, nor revoke A's invitation through B's own address.
    expect((await as(w.server, w.bossB).get(`/api/v1/messes/${w.messA}/staff-invitations`)).status).toBe(404);
    expect((await as(w.server, w.bossB).post(`/api/v1/messes/${w.messB}/staff-invitations/${a.id}/revoke`)).status).toBe(404);
    expect((await prisma.staffInvitation.findUniqueOrThrow({ where: { id: a.id } })).revokedAt).toBeNull();
  });

  it("an invitation of mess B never adds a membership in mess A", async () => {
    const b = await make(w.messB, w.bossB);
    const staff = await newcomer();
    expect((await accept(b.token, staff)).body.messId).toBe(w.messB);
    expect(await roleIn(staff.id, w.messA)).toBeNull();
  });

  it("the request cannot choose the mess or the role", async () => {
    const made = await make();
    const staff = await newcomer();
    const res = await as(w.server, staff).post(`/api/v1/staff-invitations/${made.token}/accept`, { messId: w.messB, role: "MESSWALA" });
    expect(res.body).toMatchObject({ messId: w.messA, role: "KITCHEN_STAFF" });
    expect(await roleIn(staff.id, w.messB)).toBeNull();
  });
});
