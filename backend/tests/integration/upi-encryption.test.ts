import { readFileSync } from "node:fs";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { parseEnv } from "../../src/config/env.js";
import { qrMatrix } from "../../src/modules/meals/manual-pass.service.js";
import { clearVerifiedPlaintext, encryptStored, upiStorageStatus } from "../../src/modules/upi/upi-backfill.js";
import { createUpiCipher, maskUpiId, UpiDecryptionError, type EncryptedUpiId, type UpiCipher } from "../../src/modules/upi/upi-cipher.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** UPI IDs at rest: AES-256-GCM, bound to their mess, never in plaintext in the database, logs, errors or audit. */
const KEY_1 = Buffer.alloc(32, 1).toString("base64");
const KEY_2 = Buffer.alloc(32, 2).toString("base64");
const v1 = createUpiCipher(`1:${KEY_1}`);
const both = createUpiCipher(`1:${KEY_1},2:${KEY_2}`);
const MESS = "0190aaaa-0000-7000-8000-0000000000a1";
const OTHER = "0190aaaa-0000-7000-8000-0000000000b2";
const SECRET_ID = "very.private.person@okhdfcbank";
const flip = (bytes: Uint8Array) => {
  const copy = new Uint8Array(bytes);
  copy[0] = copy[0]! ^ 1;
  return copy;
};
const reasonOf = (cipher: UpiCipher, messId: string, value: EncryptedUpiId) => {
  try {
    cipher.decrypt(messId, value);
    return "decrypted";
  } catch (err) {
    expect(err).toBeInstanceOf(UpiDecryptionError);
    expect(String((err as Error).message)).not.toContain(SECRET_ID);
    return (err as UpiDecryptionError).reason;
  }
};

describe("cipher", () => {
  it("round-trips, storing ciphertext, a 12-byte nonce, a 16-byte tag and the key version", () => {
    const value = v1.encrypt(MESS, SECRET_ID);
    expect([value.nonce.length, value.authTag.length, value.keyVersion]).toEqual([12, 16, 1]);
    expect(Buffer.from(value.ciphertext).toString("latin1")).not.toContain("private");
    expect(v1.decrypt(MESS, value)).toBe(SECRET_ID);
  });

  it("uses a different nonce, and so different ciphertext, every time", () => {
    const values = Array.from({ length: 500 }, () => v1.encrypt(MESS, SECRET_ID));
    expect(new Set(values.map((v) => Buffer.from(v.nonce).toString("hex"))).size).toBe(500);
    expect(new Set(values.map((v) => Buffer.from(v.ciphertext).toString("hex"))).size).toBe(500);
  });

  it("refuses altered ciphertext, nonce or tag, a truncated tag, and a value moved to another mess", () => {
    const value = v1.encrypt(MESS, SECRET_ID);
    for (const altered of [
      { ...value, ciphertext: flip(value.ciphertext) },
      { ...value, nonce: flip(value.nonce) },
      { ...value, authTag: flip(value.authTag) },
      { ...value, authTag: value.authTag.slice(0, 4) },
    ]) expect(reasonOf(v1, MESS, altered)).toBe("AUTHENTICATION_FAILED");
    expect(reasonOf(v1, OTHER, value)).toBe("AUTHENTICATION_FAILED");
  });

  it("rotates: new values use the highest version, old ones stay readable, unknown versions are refused", () => {
    const old = v1.encrypt(MESS, SECRET_ID);
    expect(both.currentVersion).toBe(2);
    expect(both.decrypt(MESS, old)).toBe(SECRET_ID);
    const fresh = both.encrypt(MESS, SECRET_ID);
    expect(fresh.keyVersion).toBe(2);
    expect(reasonOf(v1, MESS, fresh)).toBe("UNKNOWN_KEY_VERSION");
    expect(reasonOf(both, MESS, { ...old, keyVersion: 2 })).toBe("AUTHENTICATION_FAILED");
  });

  it("masks for display", () => {
    expect(maskUpiId("ramesh.k@okhdfcbank")).toBe("ra•••@okhdfcbank");
    expect(maskUpiId("asha@ybl")).toBe("a•••@ybl");
  });
});

describe("the key", () => {
  const env = (value?: string) => parseEnv({ DATABASE_URL: "postgresql://x:y@localhost/z", UPI_ENCRYPTION_KEYS: value });

  it("may be absent, and the app still starts", () => {
    expect(env(undefined).UPI_ENCRYPTION_KEYS).toBeUndefined();
  });
  it.each([`1:${KEY_1}`, `1:${KEY_1},2:${KEY_2}`])("accepts a valid key list", (value) => {
    expect(() => env(value)).not.toThrow();
  });
  it.each([
    ["no version", KEY_1],
    ["too short", `1:${Buffer.alloc(16, 1).toString("base64")}`],
    ["too long", `1:${Buffer.alloc(48, 1).toString("base64")}`],
    ["not base64", "1:this is not a key"],
    ["version zero", `0:${KEY_1}`],
    ["duplicate version", `1:${KEY_1},1:${KEY_2}`],
    ["one good and one bad", `1:${KEY_1},2:short`],
  ])("stops startup when it is invalid (%s), without printing it", (_name, value) => {
    let message = "";
    try {
      env(value);
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain("UPI_ENCRYPTION_KEYS");
    expect(message).not.toContain(value);
    expect(message).not.toContain(KEY_2);
  });
});

describe("with the database", () => {
  const prisma = createTestPrisma();
  afterAll(() => prisma.$disconnect());
  let w: World;
  let app: ReturnType<typeof buildTestApp>;
  const url = (messId = w.messA) => `/api/v1/messes/${messId}/billing/upi`;
  /** Sets mess A's one UPI account: adds it the first time, replaces its ID afterwards. */
  const save = async (upiId: string) => {
    const existing = await row();
    return existing ? as(app.app, w.boss).put(`${url()}/accounts/${existing.id}`, { upiId }) : as(app.app, w.boss).post(`${url()}/accounts`, { upiId });
  };
  const get = () => as(app.app, w.boss).get(url());
  const row = () => prisma.messUpiAccount.findFirst({ where: { messId: w.messA } });
  const qrFor = (upiId: string) => qrMatrix(`upi://pay?pa=${upiId}&pn=Annapurna%20Mess&cu=INR`);
  /** A row as it was saved before encryption existed; the trigger that forbids this today is off for the insert. */
  async function legacy(messId: string, upiId: string) {
    await prisma.$transaction([
      prisma.$executeRawUnsafe(`ALTER TABLE mess_upi_accounts DISABLE TRIGGER mess_upi_accounts_no_new_plaintext`),
      prisma.messUpiAccount.create({ data: { messId, isPrimary: true, upiId } }),
      prisma.$executeRawUnsafe(`ALTER TABLE mess_upi_accounts ENABLE TRIGGER mess_upi_accounts_no_new_plaintext`),
    ]);
  }

  beforeEach(async () => {
    w = await buildWorld(prisma);
    app = buildTestApp({ prisma, upiCipher: v1 });
  }, 60_000);

  it("stores only ciphertext, returns only the masked ID, and still produces the same QR code", async () => {
    const saved = await save(SECRET_ID);
    expect(saved.status).toBe(201);
    expect(saved.body).toEqual({ accounts: [{ id: expect.any(String), upiId: "ve•••@okhdfcbank", primary: true }], payment: { upiId: "ve•••@okhdfcbank", qr: qrFor(SECRET_ID) } });
    expect((await get()).body).toEqual(saved.body);
    const stored = (await row())!;
    expect(stored).toMatchObject({ upiId: null, keyVersion: 1 });
    expect([stored.nonce!.length, stored.authTag!.length]).toEqual([12, 16]);
    expect(Buffer.from(stored.ciphertext!).toString("latin1")).not.toContain("private");
  });

  it("keeps the plaintext out of the audit log, the activity feed, application logs and error responses", async () => {
    await save(SECRET_ID);
    await save(`second.${SECRET_ID}`);
    const activity = await as(app.app, w.boss).get(`/api/v1/messes/${w.messA}/activity`);
    expect(activity.status).toBe(200);
    const rejected = await save(`${SECRET_ID}&am=1`);
    expect(rejected.status).toBe(400);
    const malformed = await request(app.app).post(`${url()}/accounts`).set("Cookie", w.boss.cookie).set("Content-Type", "application/json").send(`{"upiId": "${SECRET_ID}"`);
    expect(malformed.status).toBe(400);
    await prisma.messUpiAccount.updateMany({ where: { messId: w.messA }, data: { authTag: new Uint8Array(16) } });
    await get();
    const audit = JSON.stringify(await prisma.auditLog.findMany());
    for (const text of [audit, JSON.stringify(activity.body), JSON.stringify(rejected.body), JSON.stringify(malformed.body), app.raw()]) {
      expect(text).not.toContain("very.private");
    }
    expect(audit).toContain("mess.upi_id_changed");
  });

  it("the database itself refuses a new plaintext value", async () => {
    await expect(prisma.messUpiAccount.create({ data: { messId: w.messA, upiId: SECRET_ID } })).rejects.toThrow(/UPI_PLAINTEXT_FORBIDDEN/);
    await save(SECRET_ID);
    await expect(prisma.messUpiAccount.updateMany({ where: { messId: w.messA }, data: { upiId: SECRET_ID } })).rejects.toThrow(/UPI_PLAINTEXT_FORBIDDEN/);
  });

  it("a tampered row yields no QR code and can be replaced by the messwala", async () => {
    await save(SECRET_ID);
    await prisma.messUpiAccount.updateMany({ where: { messId: w.messA }, data: { ciphertext: flip((await row())!.ciphertext!) } });
    expect((await get()).body).toEqual({ accounts: [{ id: expect.any(String), upiId: null, primary: true }], payment: null });
    expect((await save("replacement@ybl")).body.payment.qr).toEqual(qrFor("replacement@ybl"));
  });

  it("a row copied from another mess does not decrypt", async () => {
    await save(SECRET_ID);
    const { ciphertext, nonce, authTag, keyVersion } = (await row())!;
    await prisma.messUpiAccount.create({ data: { messId: w.messB, isPrimary: true, ciphertext, nonce, authTag, keyVersion } });
    expect((await as(app.app, w.bossB).get(url(w.messB))).body).toEqual({ accounts: [{ id: expect.any(String), upiId: null, primary: true }], payment: null });
  });

  it("is closed to signed-out callers, kitchen staff and other messes, for reading and writing", async () => {
    await save(SECRET_ID);
    const before = await row();
    expect((await request(app.app).get(url())).status).toBe(401);
    expect((await request(app.app).post(`${url()}/accounts`).send({ upiId: "thief@ybl" })).status).toBe(401);
    for (const [who, status] of [[w.kitchen, 403], [w.bossB, 404]] as const) {
      expect((await as(app.app, who).get(url())).status).toBe(status);
      expect((await as(app.app, who).post(`${url()}/accounts`, { upiId: "thief@ybl" })).status).toBe(status);
      expect((await as(app.app, who).put(`${url()}/accounts/${before!.id}`, { upiId: "thief@ybl" })).status).toBe(status);
      expect((await as(app.app, who).get(`/api/v1/messes/${w.messA}/billing/accounts/${w.ravi}/upi`)).status).toBe(status);
    }
    expect((await request(app.app).post("/api/v1/public/bills").send({ token: "a".repeat(43) })).status).toBe(404);
    expect(await row()).toEqual(before);
  });

  it("without a key, nothing can be saved or read, and nothing falls back to plaintext", async () => {
    await save(SECRET_ID);
    const keyless = buildTestApp({ prisma });
    expect((await as(keyless.app, w.boss).post(`${url()}/accounts`, { upiId: "new@ybl" })).body.error.code).toBe("UPI_NOT_CONFIGURED");
    expect((await as(keyless.app, w.boss).get(url())).body.error.code).toBe("UPI_NOT_CONFIGURED");
  });

  describe("existing plaintext values", () => {
    beforeEach(async () => {
      await legacy(w.messA, SECRET_ID);
    });

    it("keep working before the backfill has run", async () => {
      expect((await get()).body).toEqual({ accounts: [{ id: expect.any(String), upiId: "ve•••@okhdfcbank", primary: true }], payment: { upiId: "ve•••@okhdfcbank", qr: qrFor(SECRET_ID) } });
    });

    it("are encrypted and verified in step 1, which removes nothing, and cleared in step 2", async () => {
      expect(await clearVerifiedPlaintext(prisma, v1)).toEqual({ done: 0, failures: [{ accountId: expect.any(String), reason: "NOT_ENCRYPTED_YET" }] });
      expect((await row())!.upiId).toBe(SECRET_ID);

      expect(await encryptStored(prisma, v1)).toEqual({ done: 1, failures: [] });
      expect(await row()).toMatchObject({ upiId: SECRET_ID, keyVersion: 1 });
      expect(await encryptStored(prisma, v1)).toEqual({ done: 0, failures: [] });

      expect(await clearVerifiedPlaintext(prisma, v1)).toEqual({ done: 1, failures: [] });
      expect((await row())!.upiId).toBeNull();
      expect(await upiStorageStatus(prisma)).toEqual({ plaintextOnly: 0, encryptedWithPlaintext: 0, encrypted: 1, byKeyVersion: { 1: 1 } });
      expect((await get()).body.payment.qr).toEqual(qrFor(SECRET_ID));
    });

    it("are not cleared when the ciphertext does not decrypt to them", async () => {
      await encryptStored(prisma, v1);
      await prisma.messUpiAccount.updateMany({ where: { messId: w.messA }, data: v1.encrypt(w.messA, "someone.else@ybl") });
      expect(await clearVerifiedPlaintext(prisma, v1)).toEqual({ done: 0, failures: [{ accountId: expect.any(String), reason: "DOES_NOT_MATCH_PLAINTEXT" }] });
      expect((await row())!.upiId).toBe(SECRET_ID);
    });

    it("are not cleared with the wrong key", async () => {
      await encryptStored(prisma, v1);
      const wrong = createUpiCipher(`1:${KEY_2}`);
      expect(await clearVerifiedPlaintext(prisma, wrong)).toEqual({ done: 0, failures: [{ accountId: expect.any(String), reason: "AUTHENTICATION_FAILED" }] });
      expect((await row())!.upiId).toBe(SECRET_ID);
    });

    it("a failed verification rolls the row back completely", async () => {
      const faulty: UpiCipher = { ...v1, encrypt: (messId, value) => v1.encrypt(messId, `${value}x`) };
      expect(await encryptStored(prisma, faulty)).toEqual({ done: 0, failures: [{ accountId: expect.any(String), reason: "READ_BACK_MISMATCH" }] });
      expect(await row()).toMatchObject({ upiId: SECRET_ID, ciphertext: null, keyVersion: null });
    });

    it("rotation re-encrypts stored values with the new key", async () => {
      await encryptStored(prisma, v1);
      await clearVerifiedPlaintext(prisma, v1);
      expect(await encryptStored(prisma, both)).toEqual({ done: 1, failures: [] });
      expect((await row())!.keyVersion).toBe(2);
      expect(both.decrypt(w.messA, (await row()) as unknown as EncryptedUpiId)).toBe(SECRET_ID);
    });
  });
});
