import { readFileSync } from "node:fs";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { qrMatrix } from "../../src/modules/meals/manual-pass.service.js";
import { createUpiCipher } from "../../src/modules/upi/upi-cipher.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/** Several UPI accounts per mess, one primary; students' QR codes always pay the primary. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const DUE = 123_405;
let w: World;
let app: ReturnType<typeof buildTestApp>;
let base: string;
const boss = () => as(app.app, w.boss);
const list = async () => (await boss().get(`${base}/upi`)).body as { accounts: { id: string; upiId: string | null; primary: boolean }[]; payment: { upiId: string; qr: unknown } | null };
const add = (upiId: string) => boss().post(`${base}/upi/accounts`, { upiId });
const edit = (id: string, upiId: string) => boss().put(`${base}/upi/accounts/${id}`, { upiId });
const makePrimary = (id: string) => boss().post(`${base}/upi/accounts/${id}/primary`);
const remove = (id: string, who = w.boss, at = base) => request(app.app).delete(`${at}/upi/accounts/${id}`).set("Cookie", who.cookie);
const three = async () => {
  for (const id of ["first.account@okhdfcbank", "second.account@ybl", "third.account@paytm"]) expect((await add(id)).status).toBe(201);
  return (await list()).accounts.map((a) => a.id) as [string, string, string];
};
const messQr = (upiId: string) => qrMatrix(`upi://pay?pa=${upiId}&pn=Annapurna%20Mess&cu=INR`);

beforeEach(async () => {
  w = await buildWorld(prisma);
  app = buildTestApp({ prisma, upiCipher: createUpiCipher(`1:${Buffer.alloc(32, 9).toString("base64")}`) });
  base = `/api/v1/messes/${w.messA}/billing`;
}, 60_000);

describe("UPI accounts", () => {
  it("adds several: the first is primary, later ones are not, each encrypted with its own nonce and listed masked", async () => {
    await three();
    expect((await list()).accounts).toEqual([
      { id: expect.any(String), upiId: "fi•••@okhdfcbank", primary: true },
      { id: expect.any(String), upiId: "se•••@ybl", primary: false },
      { id: expect.any(String), upiId: "th•••@paytm", primary: false },
    ]);
    const rows = await prisma.messUpiAccount.findMany();
    expect(rows.every((r) => r.upiId === null && r.ciphertext && r.nonce?.length === 12 && r.authTag?.length === 16 && r.keyVersion === 1)).toBe(true);
    expect(new Set(rows.map((r) => Buffer.from(r.nonce!).toString("hex"))).size).toBe(3);
    expect(JSON.stringify(await list())).not.toMatch(/first\.account|second\.account|third\.account/);
  });

  it("edits one account without touching the others or which is primary", async () => {
    const [a, b] = await three();
    const others = await prisma.messUpiAccount.findMany({ where: { id: { not: b } }, orderBy: { id: "asc" } });
    const res = await edit(b, "renamed.account@oksbi");
    expect(res.status).toBe(200);
    expect(res.body.accounts.find((x: { id: string }) => x.id === b)).toEqual({ id: b, upiId: "re•••@oksbi", primary: false });
    expect(res.body.accounts.find((x: { id: string; primary: boolean }) => x.primary).id).toBe(a);
    expect(await prisma.messUpiAccount.findMany({ where: { id: { not: b } }, orderBy: { id: "asc" } })).toEqual(others);
  });

  it("removes a non-primary account, refuses to remove the primary while others exist, and allows removing the last one", async () => {
    const [a, b, c] = await three();
    expect((await remove(b)).status).toBe(200);
    const refused = await remove(a);
    expect([refused.status, refused.body.error.code]).toEqual([409, "UPI_PRIMARY_IN_USE"]);
    expect((await list()).accounts.find((x) => x.primary)?.id).toBe(a);
    expect((await remove(c)).status).toBe(200);
    expect((await remove(a)).body).toEqual({ accounts: [], payment: null });
    expect((await add("fresh.start@ybl")).body.accounts).toEqual([{ id: expect.any(String), upiId: "fr•••@ybl", primary: true }]);
  });

  it("limits how many a mess can have", async () => {
    for (let i = 0; i < 10; i += 1) expect((await add(`account${i}@ybl`)).status).toBe(201);
    expect((await add("one.too.many@ybl")).body.error.code).toBe("UPI_ACCOUNT_LIMIT");
  });

  it("audits each change by account id, never by UPI ID", async () => {
    const [a, b, c] = await three();
    await edit(b, "renamed.account@oksbi");
    await makePrimary(b);
    await remove(c);
    const audit = await prisma.auditLog.findMany({ where: { action: "mess.upi_id_changed" }, orderBy: { createdAt: "asc" }, select: { metadata: true } });
    expect(audit.map((x) => x.metadata)).toEqual([
      { change: "added", accountId: a }, { change: "added", accountId: b }, { change: "added", accountId: c },
      { change: "edited", accountId: b }, { change: "primary_changed", accountId: b }, { change: "removed", accountId: c },
    ]);
    expect(JSON.stringify(audit) + app.raw()).not.toMatch(/first\.account|second\.account|third\.account|renamed\.account/);
  });
});

describe("the primary account", () => {
  it("is exactly one, before and after switching, even when switches race", async () => {
    const [a, b, c] = await three();
    expect((await makePrimary(c)).body.accounts.filter((x: { primary: boolean }) => x.primary)).toEqual([{ id: c, upiId: "th•••@paytm", primary: true }]);
    await Promise.all([makePrimary(a), makePrimary(b), makePrimary(c), makePrimary(b), makePrimary(a)]);
    expect(await prisma.messUpiAccount.count({ where: { messId: w.messA, isPrimary: true } })).toBe(1);
  });

  it("cannot be doubled even by writing to the database directly", async () => {
    const [, b] = await three();
    await expect(prisma.messUpiAccount.update({ where: { id: b }, data: { isPrimary: true } })).rejects.toThrow();
  });

  it("decides the QR code, and switching it changes new QR codes, including an already shared bill link", async () => {
    const today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
    const month = today.slice(0, 7);
    expect((await boss().post(`${base}/policy`, { effectiveFrom: `${month}-01`, skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" })).status).toBe(201);
    const preview = await boss().post(`${base}/cycles/preview-open`, { month });
    expect((await boss().post(`${base}/cycles/open`, { month, previewHash: preview.body.previewHash })).body.error).toBeUndefined();
    const dues = await request(app.app).post(`${base}/accounts/${w.ravi}/adjustments`).set("Cookie", w.boss.cookie).set("Idempotency-Key", "upi-accounts-dues").send({ amountPaise: DUE, reason: "Opening dues for the test" });
    expect(dues.body.error).toBeUndefined();

    const [, b] = await three();
    const uriFor = (upiId: string) => `upi://pay?pa=${upiId}&pn=Annapurna%20Mess&am=1234.05&cu=INR&tn=Mess%20bill%20Ravi%20Kumar`;
    const token = (await boss().post(`${base}/accounts/${w.ravi}/bill-link`)).body.token as string;
    const student = async () => (await request(app.app).post("/api/v1/public/bills").send({ token })).body;
    expect((await student()).payment.uri).toBe(uriFor("first.account@okhdfcbank"));
    expect((await list()).payment?.qr).toEqual(messQr("first.account@okhdfcbank"));

    expect((await makePrimary(b)).status).toBe(200);
    const after = await student();
    expect(after).toMatchObject({ duePaise: DUE, payment: { upiId: "se•••@ybl", uri: uriFor("second.account@ybl"), qr: qrMatrix(uriFor("second.account@ybl")) } });
    expect((await boss().get(`${base}/accounts/${w.ravi}/upi`)).body).toEqual(after);
    expect((await list()).payment?.qr).toEqual(messQr("second.account@ybl"));
  });

  it("if it cannot be decrypted there is no QR code at all: another account is never used instead", async () => {
    const [a] = await three();
    await prisma.messUpiAccount.update({ where: { id: a }, data: { authTag: new Uint8Array(16) } });
    const state = await list();
    expect(state.payment).toBeNull();
    expect(state.accounts.map((x) => [x.upiId, x.primary])).toEqual([[null, true], ["se•••@ybl", false], ["th•••@paytm", false]]);
  });

  it("an unreadable account cannot be made primary", async () => {
    const [a, b] = await three();
    await prisma.messUpiAccount.update({ where: { id: b }, data: { authTag: new Uint8Array(16) } });
    expect((await makePrimary(b)).body.error.code).toBe("UPI_ACCOUNT_UNREADABLE");
    expect((await list()).accounts.find((x) => x.primary)?.id).toBe(a);
  });
});

describe("access", () => {
  it("is closed to signed-out callers and kitchen staff, on every operation", async () => {
    const [, b] = await three();
    const before = await prisma.messUpiAccount.findMany({ orderBy: { id: "asc" } });
    const anonymous = request(app.app);
    expect((await anonymous.get(`${base}/upi`)).status).toBe(401);
    expect((await request(app.app).post(`${base}/upi/accounts`).send({ upiId: "thief@ybl" })).status).toBe(401);
    expect((await request(app.app).put(`${base}/upi/accounts/${b}`).send({ upiId: "thief@ybl" })).status).toBe(401);
    expect((await request(app.app).post(`${base}/upi/accounts/${b}/primary`).send({})).status).toBe(401);
    expect((await request(app.app).delete(`${base}/upi/accounts/${b}`)).status).toBe(401);
    const k = as(app.app, w.kitchen);
    expect((await k.get(`${base}/upi`)).status).toBe(403);
    expect((await k.post(`${base}/upi/accounts`, { upiId: "thief@ybl" })).status).toBe(403);
    expect((await k.put(`${base}/upi/accounts/${b}`, { upiId: "thief@ybl" })).status).toBe(403);
    expect((await k.post(`${base}/upi/accounts/${b}/primary`)).status).toBe(403);
    expect((await remove(b, w.kitchen)).status).toBe(403);
    expect(await prisma.messUpiAccount.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  });

  it("another mess's owner can touch nothing, through either mess's address", async () => {
    const [, b] = await three();
    const before = await prisma.messUpiAccount.findMany({ orderBy: { id: "asc" } });
    const own = `/api/v1/messes/${w.messB}/billing`;
    const other = as(app.app, w.bossB);
    for (const at of [base, own]) {
      expect((await other.put(`${at}/upi/accounts/${b}`, { upiId: "thief@ybl" })).status).toBe(404);
      expect((await other.post(`${at}/upi/accounts/${b}/primary`)).status).toBe(404);
      expect((await remove(b, w.bossB, at)).status).toBe(404);
    }
    expect((await other.get(`${own}/upi`)).body).toEqual({ accounts: [], payment: null });
    expect(await prisma.messUpiAccount.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  });
});

describe("the migration from one UPI ID per mess", () => {
  it("makes the existing ID the primary account, plaintext or encrypted, without changing a byte of it", async () => {
    const sql = (name: string) => readFileSync(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
    const original = sql("20261216150000_upi_payments");
    const client = new pg.Client({ connectionString: getTestDatabaseUrl() });
    await client.connect();
    try {
      // The table exactly as it was before, built from the real earlier migrations, in a schema of its own.
      await client.query(`DROP SCHEMA IF EXISTS upi_migration_test CASCADE; CREATE SCHEMA upi_migration_test; SET search_path TO upi_migration_test`);
      await client.query(`CREATE TABLE messes (id uuid PRIMARY KEY)`);
      await client.query(/CREATE TABLE "mess_upi_settings"[\s\S]*?\);/.exec(original)![0]);
      await client.query(/ALTER TABLE "mess_upi_settings" ADD CONSTRAINT[^;]*;/.exec(original)![0]);
      await client.query(`INSERT INTO messes VALUES ('0190aaaa-0000-7000-8000-0000000000a1'), ('0190aaaa-0000-7000-8000-0000000000b2')`);
      await client.query(`INSERT INTO mess_upi_settings (mess_id, upi_id) VALUES ('0190aaaa-0000-7000-8000-0000000000a1', 'kept.exactly@okbank')`);
      await client.query(sql("20261216180000_upi_encryption"));
      await client.query(`INSERT INTO mess_upi_settings (mess_id, ciphertext, nonce, auth_tag, key_version) VALUES ('0190aaaa-0000-7000-8000-0000000000b2', '\\xdeadbeef', '\\x000102030405060708090a0b', '\\x000102030405060708090a0b0c0d0e0f', 1)`);
      const columns = `mess_id, upi_id, ciphertext, nonce, auth_tag, key_version, updated_at`;
      const before = (await client.query(`SELECT ${columns} FROM mess_upi_settings ORDER BY mess_id`)).rows;

      await client.query(sql("20261216210000_upi_accounts"));

      expect((await client.query(`SELECT ${columns} FROM mess_upi_accounts ORDER BY mess_id`)).rows).toEqual(before);
      expect((await client.query(`SELECT count(DISTINCT id)::int AS ids, bool_and(is_primary) AS all_primary FROM mess_upi_accounts`)).rows).toEqual([{ ids: 2, all_primary: true }]);
      await expect(client.query(`INSERT INTO mess_upi_accounts (id, mess_id, upi_id) VALUES (gen_random_uuid(), '0190aaaa-0000-7000-8000-0000000000a1', 'new@plain')`)).rejects.toThrow(/UPI_PLAINTEXT_FORBIDDEN/);
      await expect(client.query(`INSERT INTO mess_upi_accounts (id, mess_id, is_primary, ciphertext, nonce, auth_tag, key_version) VALUES (gen_random_uuid(), '0190aaaa-0000-7000-8000-0000000000a1', true, '\\xaa', '\\x000102030405060708090a0b', '\\x000102030405060708090a0b0c0d0e0f', 1)`)).rejects.toThrow(/mess_upi_accounts_one_primary/);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS upi_migration_test CASCADE`);
      await client.end();
    }
  });
});
