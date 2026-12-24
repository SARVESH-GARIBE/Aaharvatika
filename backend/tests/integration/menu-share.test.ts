import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMenuShareService } from "../../src/modules/menus/menu-share.service.js";
import { createPublishedMenuService } from "../../src/modules/menus/published-menu.service.js";
import { as, at, buildWorld, day, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The student menu link: a random, rotatable token (never the mess id) opens ONE mess's published menus with no
 * account. Only current PUBLISHED versions go out — drafts and withdrawn meals never do — through the same
 * allow-listed read the kitchen uses, minus the mess id. Mess A runs in UTC; menus are published in month m(0).
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
const shareAt = (t: Date) => createMenuShareService(prisma, createPublishedMenuService(prisma, { clock: () => t }), { clock: () => t });
const pub = (w: World) => (token: string, query = "") => request(w.server).get(`/api/v1/public/menus/${token}${query}`);
const manage = (w: World, who: World["boss"], messId: string, method: "get" | "post" | "delete") =>
  request(w.server)[method](`/api/v1/messes/${messId}/menu-share`).set("Cookie", who.cookie).send(method === "post" ? {} : undefined);

beforeAll(async () => {
  w = await buildWorld(prisma);
}, 60_000);

describe("student menu link", () => {
  it("is off until the messwala turns it on; only the messwala of that mess can manage it; rotate and off take effect at once", async () => {
    expect((await manage(w, w.boss, w.messA, "get")).body).toEqual({ enabled: false, token: null });
    expect((await manage(w, w.kitchen, w.messA, "post")).status).toBe(403);
    expect([403, 404]).toContain((await manage(w, w.bossB, w.messA, "post")).status);

    const on = await manage(w, w.boss, w.messA, "post");
    expect(on.status).toBe(200);
    expect(on.headers["cache-control"]).toBe("no-store");
    const first = on.body.token as string;
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first).not.toContain(w.messA);

    const res = await pub(w)(first); // no cookie at all
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-robots-tag"]).toContain("noindex");
    expect(res.body.mess).toEqual({ name: "Annapurna Mess" });
    expect(res.body.days).toHaveLength(7);
    expect(res.body.days[0].date).toBe(res.body.businessDate);
    expect(JSON.stringify(res.body)).not.toContain(w.messA);

    const rotated = (await manage(w, w.boss, w.messA, "post")).body.token as string;
    expect(rotated).not.toBe(first);
    expect((await pub(w)(first)).status).toBe(404);
    expect((await pub(w)(rotated)).status).toBe(200);

    expect((await manage(w, w.boss, w.messA, "delete")).body).toEqual({ enabled: false, token: null });
    const off = await pub(w)(rotated);
    expect(off.status).toBe(404);
    expect(off.body.error?.code ?? off.body.code).toBe("MENU_LINK_NOT_FOUND");
    for (const bad of ["x", "../../messes", w.messA, "A".repeat(23)]) expect((await pub(w)(encodeURIComponent(bad))).status).toBe(404);

    const audit = await prisma.auditLog.findMany({ where: { messId: w.messA, action: { startsWith: "menu.share_link" } }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["menu.share_link_enabled", "menu.share_link_rotated", "menu.share_link_disabled"]);
    expect(JSON.stringify(audit)).not.toContain(rotated);
  });

  it("each link opens only its own, non-suspended mess", async () => {
    const a = (await manage(w, w.boss, w.messA, "post")).body.token as string;
    const b = (await manage(w, w.bossB, w.messB, "post")).body.token as string;
    expect((await pub(w)(a)).body.mess.name).toBe("Annapurna Mess");
    expect((await pub(w)(b)).body.mess.name).toBe("Bhojan Mess");
    await prisma.mess.update({ where: { id: w.messB }, data: { status: "SUSPENDED" } });
    try {
      expect((await pub(w)(b)).status).toBe(404);
    } finally {
      await prisma.mess.update({ where: { id: w.messB }, data: { status: "ACTIVE" } });
    }
  });

  it("shows only published menus: no drafts, nothing withdrawn, unpublished days empty; the week stays in range", async () => {
    const m0 = w.m(0);
    await publishRange(w, day(m0, 1), day(m0, 10), [day(m0, 3)]);
    const base = `/api/v1/messes/${w.messA}`;
    // A draft change after publishing, and a withdrawn day.
    expect((await as(w.server, w.boss).put(`${base}/menu-days/${day(m0, 2)}/overrides/${w.meal.Lunch}`, { kind: "CONTENT", items: [{ name: "Secret paneer" }] })).status).toBe(200);
    expect((await as(w.server, w.boss).post(`${base}/menu-publications/withdraw`, { from: day(m0, 4), to: day(m0, 4) })).status).toBe(201);
    const token = (await manage(w, w.boss, w.messA, "get")).body.token as string;

    const week = await shareAt(at(day(m0, 1), "08:00")).read(token, undefined);
    expect(week.range).toMatchObject({ from: day(m0, 1), to: day(m0, 7) });
    expect(week.days.map((d) => d.date)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => day(m0, n)));
    const lunch = week.days[1]!.meals.find((m) => m.mealTypeId === w.meal.Lunch)!;
    expect(lunch.items.map((i) => i.name)).toEqual(["Dal", "Rice"]); // the draft is not published
    expect(week.days[2]!.meals).toEqual([]); // never published
    expect(week.days[3]!.meals).toEqual([]); // withdrawn
    expect(week.days[4]!.meals.map((m) => m.name)).toEqual(["Lunch", "Dinner"]);
    const text = JSON.stringify(week);
    for (const hidden of ["Secret paneer", w.messA, "createdBy", "publishedByName", "template", "Ravi", "+91"]) expect(text).not.toContain(hidden);

    // Paging is clamped to [today − 7, today + 27].
    const t = at(day(m0, 10), "08:00");
    expect((await shareAt(t).read(token, "2000-01-01")).range).toMatchObject({ from: day(m0, 3), earliest: day(m0, 3) });
    const far = await shareAt(t).read(token, "2999-01-01");
    expect(far.range.to).toBe(far.range.latest);
    expect(far.days).toHaveLength(7);
  }, 120_000);
});
