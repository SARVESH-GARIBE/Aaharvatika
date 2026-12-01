import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../src/config/database.js";
import { resetDatabase } from "../helpers/db.js";
import { assertLocalTestDatabaseUrl, getTestDatabaseUrl } from "../helpers/test-database.js";
import { DISPOSABLE_MARKER, verifyDisposableTestDatabase } from "../helpers/verify-test-database.js";

const SECRET = "s3cret-pw";
const at = (host: string, rest = "aaharvatika_test") => `postgresql://app:${SECRET}@${host}/${rest}`;

/** The error thrown for a URL, asserting it never carries the credentials or the URL. */
function refusal(url: string, nodeEnv = "test"): string {
  let message = "";
  try {
    assertLocalTestDatabaseUrl(url, nodeEnv);
  } catch (err) {
    message = String((err as Error).stack ?? err) + JSON.stringify(err);
  }
  expect(message, `expected a refusal for ${url.replace(SECRET, "***")}`).toContain("Refusing to run integration tests");
  expect(message).not.toContain(SECRET);
  return message;
}

describe("test database URL check", () => {
  it.each([
    at("ep-cool-name-123456-pooler.ap-southeast-1.aws.neon.tech:5432"),
    at("ep-cool-name-123456.ap-southeast-1.aws.neon.tech:5432"),
    `${at("ep-cool-name-123456.us-east-2.aws.neon.tech:5432")}?sslmode=require&channel_binding=require`,
  ])("rejects a Neon database even though its name ends in _test (%#)", (url) => {
    expect(refusal(url)).toContain("hosted and remote databases are never used");
  });

  it.each([
    "db.abcdefgh.supabase.co:5432",
    "mydb.c1a2b3.ap-south-1.rds.amazonaws.com:5432",
    "dpg-abc123-a.oregon-postgres.render.com:5432",
    "postgres.railway.internal:5432",
    "db.invalid:5432",
    "192.168.1.20:5432",
    "10.0.0.5:5432",
    "0.0.0.0:5432",
    "host.docker.internal:5432",
    "localhost.example.com:5432",
    "127.0.0.1.nip.io:5432",
    "LOCALHOST:5432",
    "127.0.0.1,db.invalid:5432",
  ])("rejects the non-local host %s", (host) => {
    expect(refusal(at(host))).toContain("must point at this machine");
  });

  it.each([
    "host=ep-x.neon.tech", // replaces the visible host
    "hostaddr=203.0.113.9",
    "port=6543",
    "dbname=aaharvatika",
    "user=owner",
    "options=endpoint%3Dep-x",
    "schema=public",
    "sslmode=require",
    "application_name=ok&host=db.invalid",
  ])("rejects a local-looking URL with ?%s", (query) => {
    expect(refusal(`${at("127.0.0.1:5432")}?${query}`)).toContain("query parameter");
  });

  it.each([
    ["not a URL at all", `app:${SECRET}`],
    ["a broken host", `postgresql://app:${SECRET}@[bad/aaharvatika_test`],
    ["another protocol", `mysql://app:${SECRET}@127.0.0.1:3306/aaharvatika_test`],
    ["no host", `postgresql:///aaharvatika_test`],
    ["no port", at("127.0.0.1")],
    ["no user", "postgresql://127.0.0.1:5432/aaharvatika_test"],
    ["no database", at("127.0.0.1:5432", "")],
    ["not a _test database", at("127.0.0.1:5432", "aaharvatika")],
    ["the development database", at("127.0.0.1:5432", "aaharvatika_dev")],
    ["_test only in the middle", at("127.0.0.1:5432", "aaharvatika_test_backup")],
    ["an extra path segment", at("127.0.0.1:5432", "prod/x_test")],
    ["an encoded name", at("127.0.0.1:5432", "prod%2Fx_test")],
    ["a fragment", at("127.0.0.1:5432", "aaharvatika_test#x")],
  ])("rejects %s", (_label, url) => {
    refusal(url);
  });

  it("rejects even a local test database when NODE_ENV=production", () => {
    expect(refusal(at("127.0.0.1:5432"), "production")).toContain("NODE_ENV is production");
  });

  it.each([
    at("127.0.0.1:5432"),
    at("localhost:5432"),
    at("[::1]:5432"),
    at("127.0.0.1:54329", "other_name_test"),
    `${at("127.0.0.1:5432")}?application_name=ci&sslmode=disable`,
  ])("accepts a local test database URL (%#)", (url) => {
    expect(() => assertLocalTestDatabaseUrl(url, "test")).not.toThrow();
  });
});

describe("getTestDatabaseUrl", () => {
  const dir = mkdtempSync(join(tmpdir(), "aaharvatika-env-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const envFile = (content: string) => {
    const path = join(dir, `${Math.random().toString(36).slice(2)}.env`);
    writeFileSync(path, content);
    return path;
  };

  it("fails when TEST_DATABASE_URL is missing, and never falls back to other database variables", () => {
    const others = `DATABASE_URL=${at("127.0.0.1:5432")}\nMIGRATION_DATABASE_URL=${at("127.0.0.1:5432")}\n`;
    expect(() => getTestDatabaseUrl({ DATABASE_URL: at("127.0.0.1:5432") }, envFile(others))).toThrow(/TEST_DATABASE_URL is not set/);
    expect(() => getTestDatabaseUrl({}, join(dir, "does-not-exist"))).toThrow(/TEST_DATABASE_URL is not set/);
  });

  it("checks the value wherever it comes from", () => {
    const hosted = at("ep-x.aws.neon.tech:5432");
    const local = at("127.0.0.1:5432");
    expect(() => getTestDatabaseUrl({}, envFile(`TEST_DATABASE_URL=${hosted}\n`))).toThrow(/Refusing/);
    expect(() => getTestDatabaseUrl({ TEST_DATABASE_URL: hosted }, envFile(`TEST_DATABASE_URL=${local}\n`))).toThrow(/Refusing/);
    expect(getTestDatabaseUrl({}, envFile(`TEST_DATABASE_URL=${local}\n`))).toBe(local);
  });
});

describe("test database server check", () => {
  const good = { name: "aaharvatika_test", address: "127.0.0.1", marker: DISPOSABLE_MARKER };

  /** A stand-in client: answers the check with `row` and records every statement that would write. */
  function fakeClient(answer: object | Error | null) {
    const writes = vi.fn(async () => 0);
    const query = vi.fn(async () => {
      if (answer instanceof Error) throw answer;
      return answer ? [answer] : [];
    });
    return { client: { $queryRaw: query, $executeRawUnsafe: writes } as unknown as PrismaClient, writes, query };
  }

  it.each([
    ["is not marked disposable", { ...good, marker: null }, "not marked disposable"],
    ["has some other comment", { ...good, marker: "production data" }, "not marked disposable"],
    ["is on a remote server (e.g. through a tunnel)", { ...good, address: "10.1.2.3" }, "loopback"],
    ["reports no server address", { ...good, address: null }, "loopback"],
    ["is not a _test database", { ...good, name: "aaharvatika" }, "_test"],
    ["returns nothing", null, "_test"],
    ["cannot be queried", new Error(`connect failed for ${at("db.invalid:5432")}`), "could not check"],
  ])("refuses, and erases nothing, when the database %s", async (_label, answer, expected) => {
    const { client, writes } = fakeClient(answer);
    await expect(resetDatabase(client)).rejects.toThrow(expected);
    await expect(verifyDisposableTestDatabase(client)).rejects.not.toThrow(SECRET);
    expect(writes).not.toHaveBeenCalled();
  });

  it("allows a marked local test database, checking each client once", async () => {
    for (const address of ["127.0.0.1", "::1"]) {
      const { client, writes, query } = fakeClient({ ...good, address });
      await resetDatabase(client);
      await resetDatabase(client);
      expect(writes).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledTimes(1);
    }
  });
});
