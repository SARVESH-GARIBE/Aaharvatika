import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { as, buildWorld, person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * "LINK <code>" from a messwala's phone: every way it can fail is ANSWERED (it used to be silent), only to the number that
 * sent it, without naming any mess or account; and a good code still links. Real database, mock provider (nothing is sent).
 *
 * World: Boss owns mess A, BossB owns mess B. A message arrives on the number of the mess named in `messId`.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const OWNER_DIGITS = "919876500101"; // how Meta delivers a +91 number: digits, no "+"
const OWNER = "+919876500101";
const OTHER = "+919876500102";
const STRANGER = "+919876500199";

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
const link = (path = "") => `/api/v1/whatsapp/owner-link${path}`;
const owners = () => createOwnerService(prisma, { deliveryEnabled: true });
const send = (from: string, text: string, messId?: string) => owners().handleInbound({ providerMessageId: `wamid.F-${++seq}`, from, text, ...(messId ? { messId } : {}) });
const dispatch = () => createOwnerDispatcher(prisma, mock).run();
const code = async (who = w.boss) => {
  const made = await as(w.server, who).post(link("/code"));
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.code as string;
};
const sent = () => mock.sent.filter((m) => m.kind === "OWNER_INFO") as Array<{ kind: "OWNER_INFO"; to: string; text: string }>;
const liveLinks = () => prisma.whatsAppOwnerLink.findMany({ where: { revokedAt: null } });
/** Sends LINK, delivers, returns the outcome and the texts that left (with where they went). */
async function tryLink(from: string, text: string, messId?: string) {
  const before = sent().length;
  const r = await send(from, text, messId);
  await dispatch();
  return { outcome: r?.outcome ?? null, out: sent().slice(before) };
}

beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  mock = createMockProvider();
  void person;
}, 60_000);

describe("a good code", () => {
  it("links the sender's number (digits without '+' are normalised) to the code's own account and confirms", async () => {
    const c = await code();
    const r = await tryLink(OWNER_DIGITS, `LINK ${c.toLowerCase()}`, w.messA);
    expect(r.outcome).toBe("LINKED");
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatchObject({ to: OWNER });
    expect(r.out[0]!.text).toMatch(/linked/i);
    const links = await liveLinks();
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ phone: OWNER, userId: w.boss.id });
  });
});

describe("a code that does not work is answered, to the sender only", () => {
  const expectFailureTo = (r: Awaited<ReturnType<typeof tryLink>>, to: string, pattern: RegExp) => {
    expect(r.outcome).toBe("LINK_NO_MATCH");
    expect(r.out).toHaveLength(1);
    expect(r.out[0]!.to).toBe(to);
    expect(r.out[0]!.text).toMatch(pattern);
    expect(r.out[0]!.text).not.toMatch(/Annapurna|Bhojan|Boss/i); // never a mess or an account
  };

  it("an unknown code", async () => {
    expectFailureTo(await tryLink(OWNER, "LINK ZZZZ-ZZZZ", w.messA), OWNER, /could not find/i);
    expect(await liveLinks()).toHaveLength(0);
  });

  it("an expired code (15 minutes), and it stays unusable", async () => {
    const c = await code();
    await prisma.$executeRaw`UPDATE whatsapp_owner_link_codes SET created_at = now() - interval '40 minutes', expires_at = now() - interval '25 minutes'`;
    expectFailureTo(await tryLink(OWNER, `LINK ${c}`, w.messA), OWNER, /expired/i);
    expect(await liveLinks()).toHaveLength(0);
  });

  it("a revoked code (a newer one replaced it)", async () => {
    const first = await code();
    const second = await code();
    expectFailureTo(await tryLink(OWNER, `LINK ${first}`, w.messA), OWNER, /no longer valid/i);
    expect((await tryLink(OWNER, `LINK ${second}`, w.messA)).outcome).toBe("LINKED");
  });

  it("an already-used code, tried from another number, links nothing new", async () => {
    const c = await code();
    expect((await tryLink(OWNER, `LINK ${c}`, w.messA)).outcome).toBe("LINKED");
    expectFailureTo(await tryLink(OTHER, `LINK ${c}`, w.messA), OTHER, /already been used/i);
    expect((await liveLinks()).map((l) => l.phone)).toEqual([OWNER]);
  });

  it("a code from a different mess's messwala, sent to this mess's number: no cross-tenant link, and no mess is named", async () => {
    const bossB = await code(w.bossB);
    expectFailureTo(await tryLink(OWNER, `LINK ${bossB}`, w.messA), OWNER, /not valid for this WhatsApp number/i);
    const boss = await code();
    expectFailureTo(await tryLink(OTHER, `LINK ${boss}`, w.messB), OTHER, /not valid for this WhatsApp number/i);
    expect(await liveLinks()).toHaveLength(0);
  });

  it("a number already linked to a different account is not taken over", async () => {
    expect((await tryLink(OWNER, `LINK ${await code()}`, w.messA)).outcome).toBe("LINKED");
    expectFailureTo(await tryLink(OWNER, `LINK ${await code(w.bossB)}`, w.messB), OWNER, /already linked to a different account/i);
    expect((await liveLinks()).map((l) => l.userId)).toEqual([w.boss.id]);
  });

  it("the sender's number is not kept once the reply has gone", async () => {
    await tryLink(OWNER, "LINK ZZZZ-ZZZZ", w.messA);
    const rows = await prisma.whatsAppOwnerMessage.findMany({ where: { topic: "LINK_FAILED" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "SENT", linkId: null, toPhone: null, detail: "INVALID" });
  });
});

describe("limits and strangers", () => {
  it("five failures are answered, the sixth gets one 'too many attempts', and then silence for the hour", async () => {
    const answers: number[] = [];
    for (let i = 0; i < 8; i++) answers.push((await tryLink(OWNER, `LINK BADD-000${i}`, w.messA)).out.length);
    expect(answers).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
    expect(sent().at(-1)!.text).toMatch(/too many/i);
    const limited = await prisma.whatsAppInbound.count({ where: { outcome: "LINK_RATE_LIMITED" } });
    expect(limited).toBe(3);
    // The limit is per number: someone else is not locked out.
    expect((await tryLink(OTHER, `LINK ${await code()}`, w.messA)).outcome).toBe("LINKED");
  });

  it("an unrelated stranger writing anything but LINK gets nothing, and nothing is queued for them", async () => {
    for (const text of ["hello", "HELP", "DUES", "JOIN ABCD-EFGH", "STOP", "PASS"]) {
      const r = await tryLink(STRANGER, text, w.messA);
      expect(r.out, text).toHaveLength(0);
    }
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(0);
  });

  it("a failure reply never goes to anyone but the sender", async () => {
    await tryLink(OWNER, "LINK ZZZZ-ZZZZ", w.messA);
    await tryLink(OTHER, "LINK YYYY-YYYY", w.messA);
    expect(sent().map((m) => m.to).sort()).toEqual([OWNER, OTHER].sort());
  });
});
