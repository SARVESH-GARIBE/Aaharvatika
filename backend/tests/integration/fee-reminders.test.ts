import { randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { generateFeeNotifications } from "../../src/modules/fee-reminders/fee-notifications.js";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, WhatsAppSendError } from "../../src/modules/whatsapp/provider.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

/**
 * Pending-fee reminders against a REAL disposable PostgreSQL: who counts as pending, the exact message, one message per
 * student, duplicate clicks, WhatsApp not connected, failures and retries, notifications, tenant isolation and roles.
 * WhatsApp is the in-memory mock: nothing is ever sent.
 */
const prisma = createTestPrisma();
const PASSWORD = "correct horse battery";
afterAll(() => prisma.$disconnect());

interface Person { id: string; email: string; cookie: string }
let server: Express;
async function person(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await request(server).post("/api/v1/auth/register").send({ email, name, password: PASSWORD });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email, cookie: ((res.headers["set-cookie"] as unknown as string[])[0] ?? "").split(";")[0] ?? "" };
}
const as = (p: Person) => ({
  get: (url: string) => request(server).get(url).set("Cookie", p.cookie),
  post: (url: string, body: object = {}, key?: string) => {
    const r = request(server).post(url).set("Cookie", p.cookie);
    return (key === undefined ? r : r.set("Idempotency-Key", key)).send(body);
  },
});

let boss: Person, bossB: Person, kitchen: Person;
let messA: string, messB: string;
let ravi: string, priya: string, asha: string, paid: string, studentB: string;
let today: string, month: string;
const base = (m = messA) => `/api/v1/messes/${m}`;
const fees = (m = messA) => `${base(m)}/fee-reminders`;
const key = () => `t-${randomUUID()}`;

async function createMess(owner: Person, name: string): Promise<string> {
  const res = await as(owner).post("/api/v1/messes", { name, timeZone: "UTC" });
  expect(res.status).toBe(201);
  return res.body.id;
}
async function enroll(owner: Person, messId: string, name: string, phone: string): Promise<string> {
  const res = await as(owner).post(`${base(messId)}/students`, { name, phone });
  expect(res.status).toBe(201);
  return res.body.id;
}
async function openThisMonth(owner: Person, messId: string) {
  const policy = await as(owner).post(`${base(messId)}/billing/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" });
  expect(policy.status).toBe(201);
  const preview = await as(owner).post(`${base(messId)}/billing/cycles/preview-open`, { month });
  const opened = await as(owner).post(`${base(messId)}/billing/cycles/open`, { month, previewHash: preview.body.previewHash });
  expect(opened.status).toBe(201);
}
const owe = (owner: Person, messId: string, memberId: string, paise: number) =>
  as(owner).post(`${base(messId)}/billing/accounts/${memberId}/adjustments`, { amountPaise: paise, reason: "Opening dues" }, key());
const pay = (owner: Person, messId: string, memberId: string, paise: number) =>
  as(owner).post(`${base(messId)}/billing/accounts/${memberId}/payments`, { amountPaise: paise, method: "CASH", reference: null, receivedOn: today }, key());
/** The student has joined WhatsApp (the consent the dispatcher requires). */
const joined = (memberId: string) => prisma.messMember.update({ where: { id: memberId }, data: { whatsappConfirmedAt: new Date() } });

function boot(connected: boolean) {
  server = buildTestApp({ prisma, config: { whatsappDeliveryEnabled: connected } }).app;
}

beforeEach(async () => {
  await resetDatabase(prisma);
  boot(true);
  [boss, bossB, kitchen] = (await Promise.all(["Boss", "BossB", "Kitchen"].map(person))) as [Person, Person, Person];
  messA = await createMess(boss, "Annapurna Mess");
  messB = await createMess(bossB, "Bhojan Mess");
  expect((await as(boss).post(`${base()}/members`, { email: kitchen.email, role: "KITCHEN_STAFF" })).status).toBe(201);
  ravi = await enroll(boss, messA, "Ravi Kumar", "+919876500001");
  priya = await enroll(boss, messA, "Priya Sharma", "+919876500002");
  asha = await enroll(boss, messA, "Asha Rao", "+919876500003");
  paid = await enroll(boss, messA, "Paid Student", "+919876500004");
  studentB = await enroll(bossB, messB, "Bina", "+919876500009");
  const [d] = await prisma.$queryRaw<{ d: string; m: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d, to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS m`;
  today = d!.d;
  month = d!.m;
  await openThisMonth(boss, messA);
  await openThisMonth(bossB, messB);
  // Ravi owes 2,500; Priya owes 4,000 and has paid 1,500 (balance 2,500... so she owes 4,000 − 1,500); Asha owes 1,000; "Paid" owes and paid in full.
  await owe(boss, messA, ravi, 250_000);
  await owe(boss, messA, priya, 400_000);
  await pay(boss, messA, priya, 150_000);
  await owe(boss, messA, asha, 100_000);
  await owe(boss, messA, paid, 300_000);
  await pay(boss, messA, paid, 300_000);
  await owe(bossB, messB, studentB, 999_900);
});

describe("who is pending", () => {
  it("lists students who owe, not the fully paid, with real figures and the exact message", async () => {
    const res = await as(boss).get(fees());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const names = res.body.items.map((i: { studentName: string }) => i.studentName);
    expect(names).toEqual(["Asha Rao", "Priya Sharma", "Ravi Kumar"]);
    expect(names).not.toContain("Paid Student");
    expect(res.body.totals).toMatchObject({ students: 3, outstandingPaise: 100_000 + 250_000 + 250_000 });
    expect(res.body.messName).toBe("Annapurna Mess");
    const priyaRow = res.body.items.find((i: { studentName: string }) => i.studentName === "Priya Sharma");
    expect(priyaRow).toMatchObject({ phone: "+919876500002", paidPaise: 150_000, outstandingPaise: 250_000, status: "PARTIALLY_PAID", dueDate: null, lastPaymentDate: today });
    const raviRow = res.body.items.find((i: { studentName: string }) => i.studentName === "Ravi Kumar");
    expect(raviRow).toMatchObject({ outstandingPaise: 250_000, paidPaise: 0, status: "UNPAID", lastPaymentDate: null });
    expect(raviRow.message).toMatch(/^Hello Ravi Kumar, this is a friendly reminder that your mess fee for .+ \d{4} is still pending\. .*₹2,500.* Please clear your pending balance\. Thank you!$/);
  });

  it("filters by status, student and amount; a payment updates the balance", async () => {
    expect((await as(boss).get(`${fees()}?status=PARTIALLY_PAID`)).body.items.map((i: { studentName: string }) => i.studentName)).toEqual(["Priya Sharma"]);
    expect((await as(boss).get(`${fees()}?memberId=${asha}`)).body.items).toHaveLength(1);
    expect((await as(boss).get(`${fees()}?minOutstandingPaise=200000`)).body.items).toHaveLength(2);
    expect((await pay(boss, messA, ravi, 250_000)).status).toBe(201);
    const after = await as(boss).get(fees());
    expect(after.body.items.map((i: { studentName: string }) => i.studentName)).toEqual(["Asha Rao", "Priya Sharma"]);
    expect(after.body.totals.outstandingPaise).toBe(350_000);
  });

  it("calls a balance carried from an earlier month overdue", async () => {
    const earlier = new Date(`${month}-01T00:00:00Z`);
    earlier.setUTCMonth(earlier.getUTCMonth() - 1);
    const prev = earlier.toISOString().slice(0, 7);
    // The month the balance is viewed from: next month; Ravi's dues were posted before it.
    const next = new Date(`${month}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const res = await as(boss).get(`${fees()}?month=${next.toISOString().slice(0, 7)}`);
    expect(res.status).toBe(200);
    expect(res.body.items.every((i: { status: string }) => i.status === "OVERDUE")).toBe(true);
    expect(res.body.totals.overdueStudents).toBe(3);
    void prev;
  });
});

describe("sending", () => {
  it("is refused while WhatsApp is not connected, and says why", async () => {
    boot(false);
    const list = await as(boss).get(fees());
    expect(list.body.whatsapp.connected).toBe(false);
    expect(list.body.items.every((i: { canSend: boolean; blockedBy: string }) => !i.canSend && i.blockedBy === "NOT_CONNECTED")).toBe(true);
    const res = await as(boss).post(`${fees()}/send`, { memberIds: [ravi] });
    expect(res.body.results[0]).toMatchObject({ outcome: "UNSUPPORTED", reason: "NOT_CONNECTED", messageId: null });
    expect(await prisma.whatsAppMessage.count({ where: { kind: "FEE_REMINDER" } })).toBe(0);
  });

  it("does not send to a student who has not joined WhatsApp, or who opted out", async () => {
    expect((await as(boss).post(`${fees()}/send`, { memberIds: [ravi] })).body.results[0]).toMatchObject({ outcome: "UNSUPPORTED", reason: "NO_CONSENT" });
    await joined(ravi);
    await prisma.messMember.update({ where: { id: ravi }, data: { whatsappOptedOutAt: new Date() } });
    expect((await as(boss).post(`${fees()}/send`, { memberIds: [ravi] })).body.results[0]).toMatchObject({ outcome: "UNSUPPORTED", reason: "OPTED_OUT" });
  });

  it("queues one personalised message per student, sends the live text, and a repeat click the same day sends nothing more", async () => {
    await Promise.all([ravi, priya].map(joined));
    const first = await as(boss).post(`${fees()}/send`, { memberIds: [ravi, priya, paid] });
    expect(first.body.totals).toMatchObject({ queued: 2, notDue: 1 });
    const again = await as(boss).post(`${fees()}/send`, { memberIds: [ravi, priya] });
    expect(again.body.totals).toMatchObject({ queued: 0, alreadySent: 2 });
    expect(await prisma.whatsAppMessage.count({ where: { kind: "FEE_REMINDER" } })).toBe(2);

    const mock = createMockProvider();
    const dispatcher = createWhatsAppDispatcher(prisma, mock, createMealsService(prisma));
    expect(await dispatcher.run()).toMatchObject({ sent: 2 });
    const texts = mock.sent.filter((m) => m.kind === "FEE_REMINDER");
    expect(texts).toHaveLength(2);
    const priyaMsg = texts.find((m) => m.kind === "FEE_REMINDER" && m.studentName === "Priya Sharma");
    expect(priyaMsg).toMatchObject({ kind: "FEE_REMINDER", to: "+919876500002" });
    expect(priyaMsg && "sentence" in priyaMsg ? priyaMsg.sentence : "").toContain("₹2,500");
    const status = await as(boss).get(`${fees()}/status?ids=${first.body.results.map((r: { messageId: string | null }) => r.messageId).filter(Boolean).join(",")}`);
    expect(status.body.items.map((i: { status: string }) => i.status)).toEqual(["SENT", "SENT"]); // accepted, never claimed delivered
  });

  it("cancels a queued reminder when the student has paid before it goes out", async () => {
    await joined(ravi);
    await as(boss).post(`${fees()}/send`, { memberIds: [ravi] });
    await pay(boss, messA, ravi, 250_000);
    const mock = createMockProvider();
    await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).run();
    expect(mock.sent).toHaveLength(0);
    const row = await prisma.whatsAppMessage.findFirstOrThrow({ where: { kind: "FEE_REMINDER" } });
    expect(row).toMatchObject({ status: "CANCELLED", detail: "NOT_DUE" });
  });

  it("one failure does not stop the others; a transient failure is retried, a permanent one is not", async () => {
    await Promise.all([ravi, priya, asha].map(joined));
    await as(boss).post(`${fees()}/send`, { memberIds: [ravi, priya, asha] });
    const mock = createMockProvider();
    mock.failNext(new WhatsAppSendError("RECIPIENT_REJECTED", false), new WhatsAppSendError("PROVIDER_UNAVAILABLE", true));
    const result = await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).run();
    expect(result).toMatchObject({ sent: 1, failed: 1, retried: 1 });
    const rows = await prisma.whatsAppMessage.findMany({ where: { kind: "FEE_REMINDER" }, select: { status: true, lastError: true } });
    expect(rows.map((r) => r.status).sort()).toEqual(["FAILED", "QUEUED", "SENT"]);
    expect(rows.find((r) => r.status === "FAILED")?.lastError).toBe("RECIPIENT_REJECTED");
  });

  it("outside the 24-hour window without an approved template the reminder waits as TEMPLATE_REQUIRED, not failed", async () => {
    await joined(ravi);
    await as(boss).post(`${fees()}/send`, { memberIds: [ravi] });
    const mock = createMockProvider();
    mock.failNext(new WhatsAppSendError("OUTSIDE_SESSION_WINDOW", false));
    const result = await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).run();
    expect(result).toMatchObject({ sent: 0, failed: 0, templateRequired: 1 });
    const rows = await prisma.whatsAppMessage.findMany({ where: { kind: "FEE_REMINDER" }, select: { status: true, lastError: true } });
    expect(rows).toEqual([{ status: "TEMPLATE_REQUIRED", lastError: "OUTSIDE_SESSION_WINDOW" }]);
  });

  it("only this mess's students are ever reminded: another mess's student id is ignored", async () => {
    const res = await as(boss).post(`${fees()}/send`, { memberIds: [studentB] });
    expect(res.body.results).toEqual([]);
    expect(await prisma.whatsAppMessage.count()).toBe(0);
    const other = await as(bossB).get(fees(messB));
    expect(other.body.items.map((i: { studentName: string }) => i.studentName)).toEqual(["Bina"]);
    expect((await as(boss).get(fees(messB))).status).toBe(404);
  });
});

describe("access", () => {
  it("is for the messwala only", async () => {
    expect((await as(kitchen).get(fees())).status).toBe(403);
    expect((await as(kitchen).post(`${fees()}/send`, { memberIds: [ravi] })).status).toBe(403);
    expect((await request(server).get(fees())).status).toBe(401);
  });
  it("rejects malformed input", async () => {
    expect((await as(boss).post(`${fees()}/send`, { memberIds: [] })).status).toBe(400);
    expect((await as(boss).post(`${fees()}/send`, { memberIds: ["nope"] })).status).toBe(400);
    expect((await as(boss).get(`${fees()}?month=2026-13`)).status).toBe(400);
  });
});

describe("notifications", () => {
  it("announces each pending fee once, a weekly summary, never a paid student, and nothing twice", async () => {
    await generateFeeNotifications(prisma);
    await generateFeeNotifications(prisma);
    const mine = await prisma.notification.findMany({ where: { messId: messA, audience: "MESSWALA", kind: { in: ["fee_pending", "fee_overdue", "fee_summary"] } }, select: { kind: true, title: true, body: true, link: true } });
    expect(mine.filter((n) => n.kind === "fee_pending")).toHaveLength(3);
    expect(mine.some((n) => /Paid Student/.test(n.title))).toBe(false);
    const summary = mine.filter((n) => n.kind === "fee_summary");
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({ title: "3 students have outstanding fees" });
    expect(summary[0]!.body).toContain("₹6,000");
    // Only this mess's: the other mess got its own, single pending notice and no summary.
    const other = await prisma.notification.findMany({ where: { messId: messB, kind: { startsWith: "fee_" } } });
    expect(other.map((n) => n.kind)).toEqual(["fee_pending"]);
    expect(mine.every((n) => n.link?.startsWith(`/m/${messA}/fees`))).toBe(true);
    // The kitchen never sees them.
    expect((await as(kitchen).get(`${base()}/notifications`)).body.items.some((n: { kind: string }) => n.kind.startsWith("fee_"))).toBe(false);
  });
  it("does not notify for a suspended mess", async () => {
    await setMessStatus(prisma, messA, "SUSPENDED");
    await generateFeeNotifications(prisma);
    expect(await prisma.notification.count({ where: { messId: messA, kind: { startsWith: "fee_" } } })).toBe(0);
  });
});
