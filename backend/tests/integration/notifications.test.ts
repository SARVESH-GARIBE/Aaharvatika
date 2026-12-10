import { OUTBOX_MAX_ATTEMPTS } from "@aaharvatika/shared";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAudit } from "../../src/modules/audit/audit.service.js";
import { recordAttempt } from "../../src/modules/billing/outbox.js";
import { createLocalHub, createPgNotificationHub, NOTIFICATION_CHANNEL } from "../../src/modules/notifications/hub.js";
import { createNotifications } from "../../src/modules/notifications/notify.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, buildWorld, day, messwala, openCycle, servicesAt, type World } from "../helpers/billing-engine.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * In-app notifications: written by the audited event's own transaction (so never for a rolled-back event, and once
 * per event), per audience, already read for the actor; kitchen copies carry no money or student details; reads and
 * read-state stay inside (mess, role); commits are announced on a channel and streamed to the right audience.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
const url = (messId: string, rest = "") => `/api/v1/messes/${messId}/notifications${rest}`;
const list = async (p: World["boss"], messId: string, q = "") => {
  const res = await as(w.server, p).get(url(messId, q));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { items: { id: string; kind: string; severity: string; important: boolean; title: string; body: string | null; link: string | null; read: boolean }[]; unread: number; nextCursor: string | null };
};

beforeAll(async () => {
  w = await buildWorld(prisma);
}, 120_000);

describe("notifications", () => {
  it("enrollments and payments reach the messwala (already read by the actor); the kitchen never sees money or names", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await openCycle(w, w.m(0), new Date());
    const { ledger } = servicesAt(prisma, new Date());
    await ledger.recordPayment(messwala(w.messA), w.ravi, "nt-pay-0001", { amountPaise: 123_450, method: "UPI", reference: null, receivedOn: today }, actorOf(w.boss));

    const boss = await list(w.boss, w.messA);
    const enrolled = boss.items.filter((n) => n.kind === "student_enrolled");
    expect(enrolled.map((n) => n.body).sort()).toEqual(["Priya Sharma", "Ravi Kumar"]);
    expect(enrolled.every((n) => n.read && n.link?.startsWith(`/m/${w.messA}/students/`))).toBe(true);
    const payment = boss.items.find((n) => n.kind === "payment");
    expect(payment).toMatchObject({ title: "Payment received", body: "₹1,234.50 from Ravi Kumar (upi)", read: true, link: `/m/${w.messA}/billing/accounts/${w.ravi}` });

    const kitchen = await list(w.kitchen, w.messA);
    expect(kitchen.items.some((n) => ["payment", "student_enrolled"].includes(n.kind))).toBe(false);
    expect(JSON.stringify(kitchen)).not.toMatch(/₹|Ravi|Priya|billing/);

    // Another mess's owner sees none of it.
    expect((await list(w.bossB, w.messB)).items.some((n) => n.body?.includes("Ravi"))).toBe(false);
    expect([403, 404]).toContain((await as(w.server, w.bossB).get(url(w.messA))).status);
  }, 30_000);

  it("closures reach the kitchen as important unread alerts; a kitchen-reported shortage alerts the messwala", async () => {
    const date = day(w.m(0), 5);
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/closures`, { date, kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Diwali holiday" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const kitchen = await list(w.kitchen, w.messA);
    const closure = kitchen.items.find((n) => n.kind === "closure_created");
    expect(closure).toMatchObject({ important: true, read: false, link: "/kitchen/menu", body: "Whole day — Diwali holiday" });
    expect(closure?.title).toMatch(/^Holiday: /);
    expect((await list(w.boss, w.messA)).items.find((n) => n.kind === "closure_created")).toMatchObject({ read: true, important: false, link: `/m/${w.messA}/closures` });

    await prisma.$transaction((tx) =>
      recordAudit(tx, { action: "shortage.reported", actorUserId: w.kitchen.id, messId: w.messA, targetType: "mess", targetId: w.messA, metadata: { mealTypeId: w.meal.Lunch, date } }),
    );
    expect((await list(w.boss, w.messA)).items.find((n) => n.kind === "shortage_reported")).toMatchObject({ important: true, read: false, severity: "WARNING", link: `/m/${w.messA}/shortages` });
    expect((await list(w.kitchen, w.messA)).items.find((n) => n.kind === "shortage_reported")).toMatchObject({ important: false, read: true, link: "/kitchen/today" });
  }, 30_000);

  it("one notification per event and audience; nothing for a rolled-back event", async () => {
    const draft = { audience: "MESSWALA" as const, kind: "test", severity: "INFO" as const, title: "Once" };
    await createNotifications(prisma, w.messA, "test:dedupe", [draft]);
    await createNotifications(prisma, w.messA, "test:dedupe", [draft]);
    expect(await prisma.notification.count({ where: { messId: w.messA, sourceKey: "test:dedupe" } })).toBe(1);

    const before = await prisma.notification.count();
    await expect(
      prisma.$transaction(async (tx) => {
        await recordAudit(tx, { action: "closure.lifted", actorUserId: w.boss.id, messId: w.messA, metadata: { date: day(w.m(0), 6) } });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await prisma.notification.count()).toBe(before);
  });

  it("marks read by id or all, only inside the caller's mess and audience; pages with a cursor", async () => {
    const kitchenBefore = await list(w.kitchen, w.messA);
    expect(kitchenBefore.unread).toBeGreaterThan(0);
    const bossItems = (await list(w.boss, w.messA)).items;

    // Foreign ids (another audience) are ignored.
    const ignored = await as(w.server, w.kitchen).post(url(w.messA, "/read"), { ids: bossItems.map((n) => n.id) });
    expect(ignored.status).toBe(200);
    expect(ignored.body.unread).toBe(kitchenBefore.unread);

    const first = kitchenBefore.items.find((n) => !n.read)!;
    const one = await as(w.server, w.kitchen).post(url(w.messA, "/read"), { ids: [first.id] });
    expect(one.body.unread).toBe(kitchenBefore.unread - 1);
    // Reading as one person leaves the messwala's own state alone.
    const bossUnread = (await list(w.boss, w.messA)).unread;
    expect((await as(w.server, w.kitchen).post(url(w.messA, "/read"), { all: true })).body.unread).toBe(0);
    expect((await list(w.boss, w.messA)).unread).toBe(bossUnread);

    const all = (await list(w.boss, w.messA)).items.map((n) => n.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(w.boss, w.messA, `?limit=2${cursor ? `&before=${cursor}` : ""}`);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((n) => n.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all);
    expect((await as(w.server, w.boss).get(url(w.messA, "?before=nonsense"))).status).toBe(400);
  }, 30_000);

  it("the kitchen reads and marks its notifications without a mess id; the messwala has no kitchen path", async () => {
    const viaMess = await list(w.kitchen, w.messA);
    const viaKitchen = await as(w.server, w.kitchen).get("/api/v1/kitchen/notifications");
    expect(viaKitchen.status).toBe(200);
    expect(viaKitchen.body).toEqual(viaMess);
    expect((await as(w.server, w.kitchen).post("/api/v1/kitchen/notifications/read", { all: true })).body).toEqual({ unread: 0 });
    expect([403, 404]).toContain((await as(w.server, w.boss).get("/api/v1/kitchen/notifications")).status); // as the other kitchen routes answer
  });

  it("a billing update that runs out of automatic attempts raises one critical alert", async () => {
    const [row] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO billing_outbox (id, mess_id, event_key, member_id, service_date, meal_type_id, source_month)
      VALUES (gen_random_uuid(), ${w.messA}::uuid, 'collection:' || gen_random_uuid(), ${w.ravi}::uuid, ${`${w.m(0)}-02`}::date, ${w.meal.Lunch}::uuid, ${`${w.m(0)}-01`}::date)
      RETURNING id::text`;
    const fail = (n: number) => recordAttempt(prisma, w.messA, row!.id, new Error("boom"), new Date(Date.UTC(2030, 0, 1, 0, n)));
    for (let n = 1; n < OUTBOX_MAX_ATTEMPTS; n++) await fail(n);
    expect(await prisma.notification.count({ where: { messId: w.messA, kind: "billing_update_failed" } })).toBe(0);
    await fail(OUTBOX_MAX_ATTEMPTS); // reaches the maximum
    await fail(OUTBOX_MAX_ATTEMPTS + 1); // beyond it: no repeat
    const alerts = (await list(w.boss, w.messA)).items.filter((n) => n.kind === "billing_update_failed");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: "CRITICAL", important: true, read: false, link: `/m/${w.messA}/billing/cycles` });
    expect((await list(w.kitchen, w.messA)).items.some((n) => n.kind === "billing_update_failed")).toBe(false);
  });

  it("announces committed notifications on the channel, and the live hub routes them by mess and audience", async () => {
    const capture = createCapturingLogger();
    const hub = createPgNotificationHub(getTestDatabaseUrl(), capture.logger);
    try {
      await expect.poll(() => capture.lines().some((l) => l["msg"] === "Notification listener ready"), { timeout: 10_000 }).toBe(true);
      const kitchenIds: (string | null)[] = [];
      const otherMess: (string | null)[] = [];
      hub.subscribe(w.messA, "KITCHEN_STAFF", (id) => kitchenIds.push(id));
      hub.subscribe(w.messB, "KITCHEN_STAFF", (id) => otherMess.push(id));

      await prisma.$transaction(async (tx) => {
        await createNotifications(tx, w.messA, "test:rolled-back", [{ audience: "KITCHEN_STAFF", kind: "test", severity: "INFO", title: "Never" }]);
        throw new Error("rollback");
      }).catch(() => undefined);
      await createNotifications(prisma, w.messA, "test:live", [
        { audience: "KITCHEN_STAFF", kind: "test", severity: "INFO", title: "Live" },
        { audience: "MESSWALA", kind: "test", severity: "INFO", title: "Live" },
      ]);
      const live = await prisma.notification.findFirstOrThrow({ where: { messId: w.messA, sourceKey: "test:live", audience: "KITCHEN_STAFF" } });
      await expect.poll(() => kitchenIds, { timeout: 5_000 }).toEqual([live.id]);
      expect(otherMess).toEqual([]);
    } finally {
      await hub.close();
    }
  }, 20_000);

  it("streams ids to subscribed staff of the right audience, and answers 204 without live delivery", async () => {
    expect((await as(w.server, w.kitchen).get(url(w.messA, "/stream"))).status).toBe(204);

    const hub = createLocalHub();
    const server = buildTestApp({ prisma, notificationHub: hub }).app.listen(0);
    try {
      const port = (server.address() as AddressInfo).port;
      // The kitchen's own path: no mess in the URL.
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/kitchen/notifications/stream`, { headers: { Cookie: w.kitchen.cookie } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const readUntil = async (needle: string) => {
        while (!text.includes(needle)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
        }
      };
      await readUntil("retry:");
      hub.deliver(JSON.stringify({ messId: w.messA, audience: "MESSWALA", id: "for-the-messwala" }));
      hub.deliver(JSON.stringify({ messId: w.messB, audience: "KITCHEN_STAFF", id: "another-mess" }));
      hub.deliver(JSON.stringify({ messId: w.messA, audience: "KITCHEN_STAFF", id: "for-the-kitchen" }));
      await readUntil("for-the-kitchen");
      expect(text).toContain('event: notification\ndata: {"id":"for-the-kitchen"}');
      expect(text).not.toMatch(/for-the-messwala|another-mess/);

      // Shutting the hub down ends open streams.
      await hub.close();
      await readUntil("\u0000never");
      expect((await reader.read()).done).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 20_000);

  it("end to end: a real event reaches the kitchen's stream through the database listener, also after the listener drops", async () => {
    const capture = createCapturingLogger();
    const hub = createPgNotificationHub(getTestDatabaseUrl(), capture.logger);
    const ready = () => capture.lines().filter((l) => l["msg"] === "Notification listener ready").length;
    const server = buildTestApp({ prisma, notificationHub: hub }).app.listen(0);
    try {
      await expect.poll(ready, { timeout: 10_000 }).toBe(1);
      const port = (server.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/kitchen/notifications/stream`, { headers: { Cookie: w.kitchen.cookie } });
      const reader = res.body!.getReader();
      let text = "";
      const readUntil = async (needle: string) => {
        while (!text.includes(needle)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += new TextDecoder().decode(value);
        }
      };
      await readUntil("retry:");
      const closeDay = async (n: number) => {
        const r = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/closures`, { date: day(w.m(0), n), kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Staff wedding" });
        expect(r.status, JSON.stringify(r.body)).toBe(201);
        return prisma.notification.findFirstOrThrow({ where: { messId: w.messA, audience: "KITCHEN_STAFF", kind: "closure_created" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      };
      const first = await closeDay(20);
      await readUntil(first.id);

      // The listener's connection is killed (e.g. a database restart): the hub reconnects and delivery resumes.
      await prisma.$executeRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND query ILIKE ${"LISTEN %"}`;
      await expect.poll(ready, { timeout: 15_000 }).toBe(2);
      await readUntil("event: resync"); // the browser re-reads whatever it may have missed meanwhile
      const second = await closeDay(21);
      await readUntil(second.id);
      expect(text).toContain(`data: {"id":"${first.id}"}`);
      expect(text).toContain(`data: {"id":"${second.id}"}`);
      await reader.cancel();
    } finally {
      await hub.close();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 40_000);

  it("is announced only for committed rows (raw LISTEN)", async () => {
    const client = new pg.Client({ connectionString: getTestDatabaseUrl() });
    await client.connect();
    const got: string[] = [];
    client.on("notification", (m) => got.push(m.payload ?? ""));
    await client.query(`LISTEN ${NOTIFICATION_CHANNEL}`);
    try {
      await createNotifications(prisma, w.messB, "test:raw", [{ audience: "MESSWALA", kind: "test", severity: "INFO", title: "Raw" }]);
      await expect.poll(() => got.length, { timeout: 5_000 }).toBe(1);
      expect(JSON.parse(got[0]!)).toMatchObject({ messId: w.messB, audience: "MESSWALA" });
    } finally {
      await client.end();
    }
  });
});
