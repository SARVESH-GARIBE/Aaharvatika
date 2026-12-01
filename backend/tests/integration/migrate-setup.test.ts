import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import migrateTestDatabase from "../setup/migrate-test-database.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

// The migration itself is replaced, so these tests only observe whether and how it would run.
vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

describe("integration-test migration setup", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(execFileSync).mockClear();
  });

  it("points BOTH migration variables at the test database, so backend/.env cannot redirect it", async () => {
    vi.stubEnv("MIGRATION_DATABASE_URL", "postgresql://owner:x@db.invalid/aaharvatika");
    vi.stubEnv("DATABASE_URL", "postgresql://owner:x@db.invalid/aaharvatika");
    await migrateTestDatabase(); // also proves the real test database passes the server check

    const options = vi.mocked(execFileSync).mock.calls[0]?.[2] as { env: Record<string, string> };
    expect(options.env["DATABASE_URL"]).toBe(getTestDatabaseUrl());
    expect(options.env["MIGRATION_DATABASE_URL"]).toBe(getTestDatabaseUrl());
  });

  it.each([
    ["a hosted database", "postgresql://app:s3cret-pw@ep-x-pooler.aws.neon.tech:5432/aaharvatika_test", /hosted and remote/],
    ["a host override", "postgresql://app:s3cret-pw@127.0.0.1:5432/aaharvatika_test?host=db.invalid", /query parameter/],
    ["an unreachable server", "postgresql://app:s3cret-pw@127.0.0.1:1/aaharvatika_test", /could not check/],
    ["a malformed URL", "postgresql://app:s3cret-pw@[bad/aaharvatika_test", /not a valid URL/],
  ])("never starts a migration for %s", async (_label, url, message) => {
    vi.stubEnv("TEST_DATABASE_URL", url);
    const failure = await migrateTestDatabase().then(
      () => new Error("did not fail"),
      (err: Error) => err,
    );
    expect(failure.message).toMatch(message);
    expect(failure.stack).not.toContain("s3cret-pw");
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
