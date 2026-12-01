import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { seedRefusalReason } from "../../prisma/seed-guard.js";

/** A host that cannot resolve (RFC 2606), so nothing here can ever reach a database. */
const urlFor = (database: string, query = "", host = "db.invalid") => `postgresql://app:s3cret-pw@${host}:5432/${database}${query}`;

const ALLOWED_NAMES = ["aaharvatika", "aaharvatika_dev", "someone_else_dev"];
const REJECTED_NAMES = [
  "neondb",
  "postgres",
  "aaharvatika_test", // belongs to the integration tests, which erase it
  "aaharvatika_prod",
  "aaharvatika-dev",
  "aaharvatika2",
  "my_aaharvatika",
  "Aaharvatika", // PostgreSQL names are case-sensitive: a different database
  "dev",
  "aaharvatika_dev_backup",
  "",
];

const NODE_ENVS = ["development", "test", "production"];
const ALLOW_SEED_VALUES = [undefined, "", "false", "TRUE", "True", "1", "yes", "on", " true", "true ", "'true'", "true"];

const check = (nodeEnv: string, allowSeed: string | undefined, databaseUrl: string) =>
  seedRefusalReason({ nodeEnv, allowSeed, databaseUrl });

describe("seed safety check", () => {
  const combinations = NODE_ENVS.flatMap((nodeEnv) =>
    ALLOW_SEED_VALUES.flatMap((allowSeed) =>
      [...ALLOWED_NAMES, ...REJECTED_NAMES].map((name) => ({ nodeEnv, allowSeed, name })),
    ),
  );

  it("allows only non-production AND ALLOW_SEED exactly 'true' AND an allowlisted name — every combination", () => {
    const allowed = combinations.filter((c) => check(c.nodeEnv, c.allowSeed, urlFor(c.name)) === null);
    expect(allowed).toEqual(
      ["development", "test"].flatMap((nodeEnv) => ALLOWED_NAMES.map((name) => ({ nodeEnv, allowSeed: "true", name }))),
    );
    expect(combinations).toHaveLength(NODE_ENVS.length * ALLOW_SEED_VALUES.length * 14);
  });

  it("rejects production even with ALLOW_SEED=true", () => {
    for (const name of ALLOWED_NAMES) {
      expect(check("production", "true", urlFor(name)), name).toContain("NODE_ENV=production");
    }
  });

  it.each(ALLOW_SEED_VALUES.filter((v) => v !== "true"))("rejects ALLOW_SEED=%j", (allowSeed) => {
    expect(check("development", allowSeed, urlFor("aaharvatika"))).toContain("set ALLOW_SEED=true");
  });

  it("development with a production database URL", () => {
    const hosted = (name: string) => urlFor(name, "?sslmode=verify-full", "production.db.invalid");
    // Without the opt-in a production connection string is refused, whatever its database name.
    expect(check("development", undefined, hosted("aaharvatika"))).not.toBeNull();
    // With it, any other production database name is still refused...
    expect(check("development", "true", hosted("aaharvatika_prod"))).not.toBeNull();
    // ...but KNOWN LIMIT: a production database named like the allowlist cannot be told apart.
    expect(check("development", "true", hosted("aaharvatika"))).toBeNull();
  });

  it("reads the database from the path only, not from query parameters or the user or host", () => {
    expect(check("development", "true", urlFor("aaharvatika", "?sslmode=verify-full"))).toBeNull();
    expect(check("development", "true", urlFor("neondb", "?dbname=aaharvatika"))).not.toBeNull();
    expect(check("development", "true", "postgresql://aaharvatika:x@aaharvatika.invalid/neondb")).not.toBeNull();
  });

  it("never puts the credentials or host in the message, even for a malformed URL", () => {
    const messages = [
      check("production", "true", urlFor("neondb")),
      check("development", undefined, urlFor("neondb")),
      check("development", "true", urlFor("neondb")),
      check("development", "true", "postgresql://app:s3cret-pw@[bad/aaharvatika"),
    ];
    for (const message of messages) {
      expect(message).toContain("Refusing to seed");
      expect(message).not.toMatch(/s3cret-pw|db\.invalid|app:/);
    }
  });
});

/**
 * The real script, to prove it uses the check before doing anything else. SEED_USER_PASSWORD is
 * left empty, so even an allowed run stops before it would create a database connection.
 * Variables set here (even to "") win over backend/.env.
 */
describe("seed script", () => {
  const run = (nodeEnv: string, allowSeed: string, databaseUrl: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "prisma/seed.ts"], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: {
        PATH: process.env["PATH"] ?? "",
        NODE_ENV: nodeEnv,
        ALLOW_SEED: allowSeed,
        DATABASE_URL: databaseUrl,
        SEED_USER_PASSWORD: "",
      },
      encoding: "utf8",
    });

  it.each([
    ["production", "true", "aaharvatika"],
    ["production", "true", "aaharvatika_dev"],
    ["development", "", "aaharvatika"],
    ["development", "false", "aaharvatika"],
    ["development", "TRUE", "aaharvatika_dev"],
    ["development", "true", "neondb"],
    ["development", "true", "aaharvatika_test"],
  ])("refuses NODE_ENV=%s ALLOW_SEED=%j database %s", (nodeEnv, allowSeed, database) => {
    const result = run(nodeEnv, allowSeed, urlFor(database));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Refusing to seed");
    expect(result.stderr).not.toContain("s3cret-pw");
  });

  it("does not echo the password of a malformed connection string", () => {
    const result = run("development", "true", "postgresql://app:s3cret-pw@[bad/aaharvatika");
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).not.toContain("s3cret-pw");
  });

  it.each(["aaharvatika", "aaharvatika_dev"])("lets database %s past the check with ALLOW_SEED=true", (database) => {
    const result = run("development", "true", urlFor(database));
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("Refusing to seed");
    expect(result.stderr).toContain("Set SEED_USER_PASSWORD"); // the next step
  });
});
