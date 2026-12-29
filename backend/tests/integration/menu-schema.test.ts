import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LOCK_LEAD_MINUTES } from "@aaharvatika/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../src/config/database.js";
import { lockInstant, phaseAt } from "../../src/modules/menus/domain/phase.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

/**
 * Step 2 of docs/features/02-menu-management.md: the menu schema, its guards and the migration's
 * backfill, tested against a REAL disposable PostgreSQL database (never a hosted one).
 *
 * Time-dependent tests build service windows from the real database clock, a few seconds away from
 * the lock instant, and wait for it: nothing here fakes a clock, because the rule under test is
 * "the database clock decides".
 */

const prisma: PrismaClient = createTestPrisma();
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDatabase(prisma));

type Db = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const HASH = "a".repeat(64);

// ── Builders ─────────────────────────────────────────────────────────────────

async function mkUser(db: Db = prisma): Promise<string> {
  const id = randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO users (id, email, name, updated_at) VALUES ($1::uuid, $2, 'Test User', now())`,
    id,
    `${id}@example.test`,
  );
  return id;
}

async function mkMess(timeZone = "UTC", db: Db = prisma): Promise<string> {
  const id = randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO messes (id, name, status, time_zone, updated_at) VALUES ($1::uuid, 'Test Mess', 'ACTIVE', $2, now())`,
    id,
    timeZone,
  );
  return id;
}

async function mkMealType(messId: string, name = "Lunch", defaultKey: string | null = null, db: Db = prisma): Promise<string> {
  const id = randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO meal_types (id, mess_id, name, default_key, sort_order, updated_at) VALUES ($1::uuid, $2::uuid, $3, $4, 1, now())`,
    id,
    messId,
    name,
    defaultKey,
  );
  return id;
}

async function mkTemplate(messId: string, name = "Standard"): Promise<string> {
  const id = randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO menu_templates (id, mess_id, name, updated_at) VALUES ($1::uuid, $2::uuid, $3, now())`,
    id,
    messId,
    name,
  );
  return id;
}

interface SetupWindow {
  messId: string;
  userId: string;
  mealTypeId: string;
  /** The lunch date (the mess's local date of the service start). */
  date: string;
  /** The meal's lock instant as the DATABASE computes it. */
  lock: Date;
  startsAt: Date;
}

/**
 * A mess, a meal type and a service window whose LOCK INSTANT is `secondsUntilLock` from now.
 * The mess's time zone is a fixed-offset zone chosen so the local service time falls around noon,
 * which keeps "ends one hour later" on the same calendar day whatever time the test runs.
 */
/**
 * SQL that yields an instant as unambiguous UTC text. A raw `timestamptz` result is read by the driver in the
 * database SESSION's time zone (configuration, not truth), so tests that compare instants with the JS clock
 * must not use it.
 */
const utcText = (expr: string) => `to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

async function openWindow(secondsUntilLock: number): Promise<SetupWindow> {
  const startMs = Math.ceil((Date.now() + (LOCK_LEAD_MINUTES * 60 + secondsUntilLock) * 1000) / 1000) * 1000;
  const startsAt = new Date(startMs);
  const offsetHours = 12 - startsAt.getUTCHours(); // -11 … +12: local hour becomes 12 (± minutes)
  const zone = offsetHours === 0 ? "Etc/UTC" : `Etc/GMT${offsetHours > 0 ? "-" : "+"}${Math.abs(offsetHours)}`;
  const local = new Date(startMs + offsetHours * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  const startTime = `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
  const endTime = `${pad(local.getUTCHours() + 1)}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;

  const messId = await mkMess(zone);
  const userId = await mkUser();
  const mealTypeId = await mkMealType(messId, "Lunch", "LUNCH");
  await prisma.$executeRawUnsafe(
    `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::time, $5::time, $6::date, $7::uuid)`,
    randomUUID(), messId, mealTypeId, startTime, endTime, date, userId,
  );
  const [row] = await prisma.$queryRawUnsafe<{ lock: string }[]>(
    `SELECT ${utcText("meal_lock_instant($1::uuid, $2::uuid, $3::date)")} AS lock`, messId, mealTypeId, date,
  );
  return { messId, userId, mealTypeId, date, lock: new Date(row!.lock), startsAt };
}

interface PublishOptions {
  messId: string;
  userId: string;
  mealTypeId: string;
  date: string;
  version: number;
  items?: string[];
  state?: "PUBLISHED" | "WITHDRAWN";
  itemCount?: number;
}

/** Inserts one publication, one meal version and its items — exactly what the service will do. */
async function publish(db: Db, o: PublishOptions): Promise<{ mealId: string }> {
  const items = o.state === "WITHDRAWN" ? [] : (o.items ?? ["Dal"]);
  const publicationId = randomUUID();
  const mealId = randomUUID();
  const withdraw = o.state === "WITHDRAWN";
  await db.$executeRawUnsafe(
    withdraw
      ? `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, created_count, unchanged_count, skipped_count, published_by)
         VALUES ($1::uuid, $2::uuid, 'WITHDRAW', $3::date, $3::date, 1, 0, 0, $4::uuid)`
      : `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, closed_days_policy, digest, created_count, unchanged_count, skipped_count, published_by)
         VALUES ($1::uuid, $2::uuid, 'PUBLISH', $3::date, $3::date, 'SKIP', '${HASH}', 1, 0, 0, $4::uuid)`,
    publicationId, o.messId, o.date, o.userId,
  );
  await db.$executeRawUnsafe(
    `INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, previous_version, state, source, publication_id,
        meal_type_name, meal_type_key, sort_order, content_hash, item_count, published_by)
     VALUES ($1::uuid, $2::uuid, $3::date, $4::uuid, $5::int, $6::int, $7::published_meal_state, $8::menu_source, $9::uuid,
        'Lunch', 'LUNCH', 1, '${HASH}', $10::int, $11::uuid)`,
    mealId, o.messId, o.date, o.mealTypeId, o.version, o.version === 1 ? null : o.version - 1,
    o.state ?? "PUBLISHED", withdraw ? null : "TEMPLATE", publicationId, o.itemCount ?? items.length, o.userId,
  );
  for (const [position, name] of items.entries()) {
    await db.$executeRawUnsafe(
      `INSERT INTO published_meal_items (id, mess_id, published_meal_id, position, name) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, $5)`,
      randomUUID(), o.messId, mealId, position, name,
    );
  }
  return { mealId };
}

const publishTx = (o: PublishOptions) => prisma.$transaction((tx) => publish(tx as unknown as Db, o));

async function count(table: string): Promise<number> {
  const [row] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`);
  return Number(row!.n);
}

// ── Structure ────────────────────────────────────────────────────────────────

describe("schema structure", () => {
  it("has every menu table, enum and function", async () => {
    const tables = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`,
    );
    for (const name of [
      "meal_types", "meal_service_windows", "menu_templates", "menu_template_meals", "menu_settings",
      "menu_day_overrides", "menu_publications", "published_meals", "published_meal_items",
    ]) {
      expect(tables.map((t) => t.table_name)).toContain(name);
    }
    const functions = await prisma.$queryRawUnsafe<{ proname: string }[]>(
      `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
    );
    for (const name of ["menu_lock_lead", "menu_local_instant", "meal_window", "meal_lock_instant"]) {
      expect(functions.map((f) => f.proname)).toContain(name);
    }
  });

  it("the database's lock lead equals the shared constant (30 minutes)", async () => {
    const [row] = await prisma.$queryRawUnsafe<{ minutes: number }[]>(`SELECT extract(epoch FROM menu_lock_lead()) / 60 AS minutes`);
    expect(Number(row!.minutes)).toBe(LOCK_LEAD_MINUTES);
    expect(LOCK_LEAD_MINUTES).toBe(30);
  });

  it("menu tables hold no correction, collection, QR or shortage data (those are Step 7's own meal_* tables)", async () => {
    // Menu Management (Steps 1–6) stays out of meal operations: none of ITS tables carries such data.
    const menuTables = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
         AND table_name ~* 'correct|collect|qr|shortage|served' AND table_name !~ '^meal_(passes|collections|collection_voids|shortages)$' AND table_name <> 'shortage_reports'
         AND table_name <> 'mess_kitchen_qr'`,
    );
    expect(menuTables).toEqual([]);
    // The dine-in kitchen QR names a MESS (its dining counter), not a menu or a student: its table is a sibling of
    // messes, outside the menu model, and refers to nothing but the mess and the people who made or revoked it.
    const kitchenQrRefs = await prisma.$queryRawUnsafe<{ ref: string }[]>(
      `SELECT DISTINCT cl.relname AS ref FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.confrelid
        WHERE c.contype = 'f' AND c.conrelid = 'mess_kitchen_qr'::regclass ORDER BY 1`,
    );
    expect(kitchenQrRefs.map((r) => r.ref)).toEqual(["messes", "users"]);
    // Step 7 · M2 adds exactly these operational tables (W4 adds meal_shortages), and no others of this kind.
    const operational = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name ~ '^meal_(passes|collections|collection_voids|shortages)$' ORDER BY 1`,
    );
    expect(operational.map((r) => r.table_name)).toEqual(["meal_collection_voids", "meal_collections", "meal_passes", "meal_shortages"]);
  });

  it("TRUNCATE (test reset) clears the menu tables too", async () => {
    const w = await openWindow(600);
    await publishTx({ ...w, version: 1 });
    expect(await count("published_meals")).toBe(1);
    await resetDatabase(prisma);
    for (const table of ["messes", "meal_types", "meal_service_windows", "menu_publications", "published_meals", "published_meal_items"]) {
      expect(await count(table)).toBe(0);
    }
  });
});

// ── Backfill ─────────────────────────────────────────────────────────────────

describe("migration backfill", () => {
  const dir = fileURLToPath(new URL("../../prisma/migrations", import.meta.url));
  const migration = readdirSync(dir).filter((d) => d.endsWith("_menu_management"));
  const sql = readFileSync(`${dir}/${migration[0]}/migration.sql`, "utf8");
  const backfill = sql.slice(sql.indexOf("-- ───────────── Backfill"), sql.lastIndexOf("COMMIT;"));

  it("is one explicit transaction and is the last thing in the file", () => {
    expect(migration).toHaveLength(1);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(sql.indexOf("BEGIN;")).toBeLessThan(sql.indexOf('CREATE TABLE "meal_types"'));
    expect(backfill).toContain('INSERT INTO "meal_types"');
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
  });

  it("gives every existing mess Breakfast, Lunch and Dinner — and no service windows", async () => {
    const a = await mkMess("Asia/Kolkata");
    const b = await mkMess("UTC");
    await prisma.$executeRawUnsafe(backfill);

    const rows = await prisma.$queryRawUnsafe<{ mess_id: string; name: string; default_key: string; sort_order: number; v: string }[]>(
      `SELECT mess_id, name, default_key, sort_order, substr(id::text, 15, 1) AS v FROM meal_types ORDER BY mess_id, sort_order`,
    );
    expect(rows).toHaveLength(6);
    for (const messId of [a, b]) {
      expect(rows.filter((r) => r.mess_id === messId).map((r) => [r.name, r.default_key, r.sort_order])).toEqual([
        ["Breakfast", "BREAKFAST", 1],
        ["Lunch", "LUNCH", 2],
        ["Dinner", "DINNER", 3],
      ]);
    }
    expect(rows.every((r) => r.v === "7")).toBe(true); // UUIDv7, like every other id
    expect(rows.some((r) => /snack/i.test(r.name))).toBe(false);
    expect(await count("meal_service_windows")).toBe(0);
  });

  it("is idempotent, and does not duplicate a default type a mess already has", async () => {
    const a = await mkMess();
    await mkMealType(a, "Midday meal", "LUNCH"); // renamed default type
    await prisma.$executeRawUnsafe(backfill);
    expect(await count("meal_types")).toBe(3); // only Breakfast and Dinner were added
    await prisma.$executeRawUnsafe(backfill);
    await prisma.$executeRawUnsafe(backfill);
    expect(await count("meal_types")).toBe(3);
    const names = await prisma.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM meal_types WHERE mess_id = $1::uuid ORDER BY name`, a);
    expect(names.map((n) => n.name)).toEqual(["Breakfast", "Dinner", "Midday meal"]);
  });

  it("does nothing on a database with no messes", async () => {
    await prisma.$executeRawUnsafe(backfill);
    expect(await count("meal_types")).toBe(0);
  });
});

// ── Tenant isolation in the database ─────────────────────────────────────────

describe("tenant isolation (composite foreign keys)", () => {
  it("refuses to link any row to another mess's meal type, template or publication", async () => {
    const userId = await mkUser();
    const messA = await mkMess();
    const messB = await mkMess();
    const typeA = await mkMealType(messA, "Lunch A", "LUNCH");
    const templateB = await mkTemplate(messB);
    const fk = /foreign key|violates/i;

    // template meal of mess B using mess A's meal type
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO menu_template_meals (id, mess_id, template_id, weekday, meal_type_id, items)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4::uuid, '[{"name":"Dal"}]')`, randomUUID(), messB, templateB, typeA,
    )).rejects.toThrow(fk);

    // override of mess B for mess A's meal type
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO menu_day_overrides (id, mess_id, date, meal_type_id, kind, items, updated_by, updated_at)
       VALUES ($1::uuid, $2::uuid, '2030-01-01', $3::uuid, 'CONTENT', '[{"name":"Dal"}]', $4::uuid, now())`, randomUUID(), messB, typeA, userId,
    )).rejects.toThrow(fk);

    // service window of mess B for mess A's meal type
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '12:00', '14:00', '2030-01-01', $4::uuid)`, randomUUID(), messB, typeA, userId,
    )).rejects.toThrow(fk);

    // default template of mess A pointing at mess B's template
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO menu_settings (mess_id, default_template_id, updated_at) VALUES ($1::uuid, $2::uuid, now())`, messA, templateB,
    )).rejects.toThrow(fk);

    // publication of mess A naming mess B's template
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, template_id, template_name, closed_days_policy, digest,
          created_count, unchanged_count, skipped_count, published_by)
       VALUES ($1::uuid, $2::uuid, 'PUBLISH', '2030-01-01', '2030-01-01', $3::uuid, 'Standard', 'SKIP', '${HASH}', 0, 0, 0, $4::uuid)`,
      randomUUID(), messA, templateB, userId,
    )).rejects.toThrow(fk);

    // a published meal of mess B pointing at mess A's meal type
    await expect(prisma.$transaction(async (tx) => {
      const pub = randomUUID();
      await tx.$executeRawUnsafe(
        `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, closed_days_policy, digest, created_count, unchanged_count, skipped_count, published_by)
         VALUES ($1::uuid, $2::uuid, 'PUBLISH', '2030-01-01', '2030-01-01', 'SKIP', '${HASH}', 0, 0, 0, $3::uuid)`, pub, messB, userId);
      await tx.$executeRawUnsafe(
        `INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, state, source, publication_id, meal_type_name, sort_order, content_hash, item_count, published_by)
         VALUES ($1::uuid, $2::uuid, '2030-01-01', $3::uuid, 1, 'PUBLISHED', 'TEMPLATE', $4::uuid, 'X', 1, '${HASH}', 1, $5::uuid)`,
        randomUUID(), messB, typeA, pub, userId);
    })).rejects.toThrow(fk);

    expect(await count("published_meals")).toBe(0);
  });

  it("a published meal may not use another mess's publication", async () => {
    const userId = await mkUser();
    const messA = await mkMess();
    const messB = await mkMess();
    const typeB = await mkMealType(messB, "Lunch B", "LUNCH");
    const pubA = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, closed_days_policy, digest, created_count, unchanged_count, skipped_count, published_by)
       VALUES ($1::uuid, $2::uuid, 'PUBLISH', '2030-01-01', '2030-01-01', 'SKIP', '${HASH}', 0, 0, 0, $3::uuid)`, pubA, messA, userId);
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, state, source, publication_id, meal_type_name, sort_order, content_hash, item_count, published_by)
       VALUES ($1::uuid, $2::uuid, '2030-01-01', $3::uuid, 1, 'PUBLISHED', 'TEMPLATE', $4::uuid, 'X', 1, '${HASH}', 1, $5::uuid)`,
      randomUUID(), messB, typeB, pubA, userId)).rejects.toThrow(/foreign key|violates/i);
  });

  it("working rows can never move to another mess", async () => {
    const a = await mkMess();
    const b = await mkMess();
    const type = await mkMealType(a);
    await expect(prisma.$executeRawUnsafe(`UPDATE meal_types SET mess_id = $1::uuid WHERE id = $2::uuid`, b, type)).rejects.toThrow(/cannot move/);
    const template = await mkTemplate(a);
    await expect(prisma.$executeRawUnsafe(`UPDATE menu_templates SET mess_id = $1::uuid WHERE id = $2::uuid`, b, template)).rejects.toThrow(/cannot move/);
  });
});

// ── Constraints ──────────────────────────────────────────────────────────────

describe("constraints", () => {
  it("meal types: default keys are Breakfast/Lunch/Dinner only, one per mess; active names unique; never deleted", async () => {
    const messId = await mkMess();
    await expect(mkMealType(messId, "Evening snacks", "EVENING_SNACKS")).rejects.toThrow(/default_key_known|check/i);
    await mkMealType(messId, "Lunch", "LUNCH");
    await expect(mkMealType(messId, "Other lunch", "LUNCH")).rejects.toThrow(/unique/i);
    await expect(mkMealType(messId, "LUNCH")).rejects.toThrow(/unique/i); // same name, different case
    const custom = await mkMealType(messId, "Evening snacks"); // custom type: null key
    await expect(prisma.$executeRawUnsafe(`DELETE FROM meal_types WHERE id = $1::uuid`, custom)).rejects.toThrow(/never deleted/);
    await prisma.$executeRawUnsafe(`UPDATE meal_types SET archived_at = now() WHERE id = $1::uuid`, custom);
    await mkMealType(messId, "Evening snacks"); // an archived type frees its name
    await expect(mkMealType(messId, " padded ")).rejects.toThrow(/name_clean|check/i);
    await expect(mkMealType(messId, "")).rejects.toThrow(/name_clean|check/i);
  });

  it("the same names may exist in two different messes", async () => {
    const a = await mkMess();
    const b = await mkMess();
    await mkMealType(a, "Lunch", "LUNCH");
    await mkMealType(b, "Lunch", "LUNCH");
    await mkTemplate(a, "Standard");
    await mkTemplate(b, "Standard");
    await expect(mkTemplate(a, "STANDARD")).rejects.toThrow(/unique/i);
  });

  it("template meals: ISO weekday, 1–30 items, one cell per weekday and meal type", async () => {
    const messId = await mkMess();
    const type = await mkMealType(messId);
    const template = await mkTemplate(messId);
    const insert = (weekday: number, items: string) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO menu_template_meals (id, mess_id, template_id, weekday, meal_type_id, items) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, $5::uuid, $6::jsonb)`,
        randomUUID(), messId, template, weekday, type, items,
      );
    await expect(insert(0, '[{"name":"x"}]')).rejects.toThrow(/weekday_iso|check/i);
    await expect(insert(8, '[{"name":"x"}]')).rejects.toThrow(/weekday_iso|check/i);
    await expect(insert(1, "[]")).rejects.toThrow(/items_array|check/i);
    await expect(insert(1, '{"name":"x"}')).rejects.toThrow(/items_array|check/i);
    await expect(insert(1, JSON.stringify(Array.from({ length: 31 }, (_, i) => ({ name: `i${i}` }))))).rejects.toThrow(/items_array|check/i);
    await insert(1, JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ name: `i${i}` }))));
    await expect(insert(1, '[{"name":"again"}]')).rejects.toThrow(/unique/i);
    await insert(7, '[{"name":"Sunday"}]');
  });

  it("overrides: CONTENT needs items; NOT_SERVED carries nothing; one per date and meal type", async () => {
    const messId = await mkMess();
    const userId = await mkUser();
    const type = await mkMealType(messId);
    const insert = (date: string, kind: string, note: string | null, items: string | null) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO menu_day_overrides (id, mess_id, date, meal_type_id, kind, note, items, updated_by, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::date, $4::uuid, $5::menu_override_kind, $6, $7::jsonb, $8::uuid, now())`,
        randomUUID(), messId, date, type, kind, note, items, userId,
      );
    await expect(insert("2030-01-01", "CONTENT", null, null)).rejects.toThrow(/kind_shape|check/i);
    await expect(insert("2030-01-01", "CONTENT", null, "[]")).rejects.toThrow(/kind_shape|check/i);
    await expect(insert("2030-01-01", "NOT_SERVED", null, '[{"name":"x"}]')).rejects.toThrow(/kind_shape|check/i);
    await expect(insert("2030-01-01", "NOT_SERVED", "a note", null)).rejects.toThrow(/kind_shape|check/i);
    await insert("2030-01-01", "CONTENT", "note", '[{"name":"Dal"}]');
    await insert("2030-01-02", "NOT_SERVED", null, null);
    await expect(insert("2030-01-01", "NOT_SERVED", null, null)).rejects.toThrow(/unique/i);
  });

  it("service windows end after they start on the same day (no overnight service)", async () => {
    const messId = await mkMess();
    const userId = await mkUser();
    const type = await mkMealType(messId);
    const insert = (s: string, e: string) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::time, $5::time, '2999-01-01', $6::uuid)`, randomUUID(), messId, type, s, e, userId);
    await expect(insert("22:00", "01:00")).rejects.toThrow(/same_day|check/i);
    await expect(insert("12:00", "12:00")).rejects.toThrow(/same_day|check/i);
    await insert("12:00", "14:30");
  });

  it("publications: a digest and policy exist exactly for PUBLISH; the range is ordered", async () => {
    const messId = await mkMess();
    const userId = await mkUser();
    const ins = (kind: string, digest: string | null, policy: string | null, from = "2030-01-01", to = "2030-01-02") =>
      prisma.$executeRawUnsafe(
        `INSERT INTO menu_publications (id, mess_id, kind, from_date, to_date, closed_days_policy, digest, created_count, unchanged_count, skipped_count, published_by)
         VALUES ($1::uuid, $2::uuid, $3::menu_publication_kind, $4::date, $5::date, $6::closed_days_policy, $7, 0, 0, 0, $8::uuid)`,
        randomUUID(), messId, kind, from, to, policy, digest, userId);
    await expect(ins("PUBLISH", null, "SKIP")).rejects.toThrow(/digest_for_publish|check/i);
    await expect(ins("PUBLISH", HASH, null)).rejects.toThrow(/policy_for_publish|check/i);
    await expect(ins("WITHDRAW", HASH, null)).rejects.toThrow(/digest_for_publish|check/i);
    await expect(ins("WITHDRAW", null, "SKIP")).rejects.toThrow(/policy_for_publish|check/i);
    await expect(ins("PUBLISH", "XYZ", "SKIP")).rejects.toThrow(/digest_hex|check|value too long/i);
    await expect(ins("PUBLISH", HASH, "SKIP", "2030-01-05", "2030-01-01")).rejects.toThrow(/range|check/i);
    await ins("PUBLISH", HASH, "SKIP");
    await ins("WITHDRAW", null, null);
  });

  it("published meals: state shape, content hash and the version chain", async () => {
    const w = await openWindow(900);
    const base = { ...w, version: 1 };
    await expect(publishTx({ ...base, state: "PUBLISHED", items: [], itemCount: 0 })).rejects.toThrow(/state_shape|check/i);
    await expect(publishTx({ ...base, state: "WITHDRAWN", itemCount: 1 })).rejects.toThrow(/state_shape|check/i);
    await expect(publishTx({ ...base, itemCount: 31, items: [] })).rejects.toThrow(/state_shape|check/i);
    expect(await count("published_meals")).toBe(0);
  });
});

// ── Immutability ─────────────────────────────────────────────────────────────

describe("published history is immutable (even for the table owner)", () => {
  it("rejects UPDATE and DELETE on versions, items, publications and service windows", async () => {
    const w = await openWindow(900);
    await publishTx({ ...w, version: 1, items: ["Dal", "Rice"] });

    const statements: Array<[string, RegExp]> = [
      [`UPDATE published_meals SET note = 'changed'`, /published_meals is append-only/],
      [`DELETE FROM published_meals`, /published_meals is append-only/],
      [`UPDATE published_meal_items SET name = 'Changed'`, /published_meal_items is append-only/],
      [`DELETE FROM published_meal_items`, /published_meal_items is append-only/],
      [`UPDATE menu_publications SET change_note = 'x'`, /menu_publications is append-only/],
      [`DELETE FROM menu_publications`, /menu_publications is append-only/],
      [`UPDATE meal_service_windows SET starts_at = '09:00'`, /meal_service_windows is append-only/],
      [`DELETE FROM meal_service_windows`, /meal_service_windows is append-only/],
    ];
    for (const [sql, message] of statements) {
      await expect(prisma.$executeRawUnsafe(sql), sql).rejects.toThrow(message);
    }
    // ... and nothing changed
    const [row] = await prisma.$queryRawUnsafe<{ note: string | null; n: bigint }[]>(
      `SELECT (SELECT note FROM published_meals LIMIT 1) AS note, (SELECT count(*) FROM published_meal_items) AS n`);
    expect(row).toMatchObject({ note: null });
    expect(Number(row!.n)).toBe(2);
  });

  it("an item cannot be added to a committed version (it now has too many)", async () => {
    const w = await openWindow(900);
    const { mealId } = await publishTx({ ...w, version: 1, items: ["Dal"] });
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO published_meal_items (id, mess_id, published_meal_id, position, name) VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'Sneaky')`,
      randomUUID(), w.messId, mealId,
    )).rejects.toThrow(/ITEM_COUNT/);
    expect(await count("published_meal_items")).toBe(1);
  });

  it("a version must have exactly item_count items at commit (too few, too many)", async () => {
    const w = await openWindow(900);
    await expect(publishTx({ ...w, version: 1, items: ["Dal"], itemCount: 2 })).rejects.toThrow(/ITEM_COUNT/);
    await expect(publishTx({ ...w, version: 1, items: ["Dal", "Rice"], itemCount: 1 })).rejects.toThrow(/ITEM_COUNT/);
    expect(await count("published_meals")).toBe(0);
    expect(await count("published_meal_items")).toBe(0);
    expect(await count("menu_publications")).toBe(0); // the whole transaction rolled back
  });

  it("versions count up one at a time, without gaps or repeats, and the database sets created_at", async () => {
    const w = await openWindow(900);
    await expect(publishTx({ ...w, version: 2 })).rejects.toThrow(/VERSION_SEQUENCE/);
    await publishTx({ ...w, version: 1 });
    await expect(publishTx({ ...w, version: 1 })).rejects.toThrow(/VERSION_SEQUENCE|unique|previous/i);
    await expect(publishTx({ ...w, version: 3 })).rejects.toThrow(/VERSION_SEQUENCE/);
    await publishTx({ ...w, version: 2 });
    await publishTx({ ...w, version: 3, state: "WITHDRAWN" });
    await publishTx({ ...w, version: 4 }); // republish after withdrawal continues the history
    const rows = await prisma.$queryRawUnsafe<{ version: number; previous_version: number | null; state: string }[]>(
      `SELECT version, previous_version, state FROM published_meals ORDER BY version`);
    expect(rows.map((r) => [r.version, r.previous_version, r.state])).toEqual([
      [1, null, "PUBLISHED"], [2, 1, "PUBLISHED"], [3, 2, "WITHDRAWN"], [4, 3, "PUBLISHED"],
    ]);

    // a supplied created_at is ignored: the database clock wins
    const [t] = await prisma.$queryRawUnsafe<{ ok: boolean }[]>(
      `SELECT bool_and(created_at > now() - interval '1 minute') AS ok FROM published_meals`);
    expect(t!.ok).toBe(true);
  });

  it("the previous_version link must match the version", async () => {
    const w = await openWindow(900);
    await expect(prisma.$transaction(async (tx) => {
      await publish(tx as unknown as Db, { ...w, version: 1 });
      await tx.$executeRawUnsafe(
        `INSERT INTO published_meals (id, mess_id, date, meal_type_id, version, previous_version, state, source, publication_id, meal_type_name, sort_order, content_hash, item_count, published_by)
         SELECT $1::uuid, mess_id, date, meal_type_id, 2, 7, state, source, publication_id, meal_type_name, sort_order, content_hash, item_count, published_by FROM published_meals LIMIT 1`,
        randomUUID());
    })).rejects.toThrow(/previous_version|check/i);
  });
});

// ── Service windows ──────────────────────────────────────────────────────────

describe("service windows", () => {
  it("meal_window returns the row with the greatest effective_from <= the date; the latest change wins ties", async () => {
    const messId = await mkMess("UTC");
    const userId = await mkUser();
    const type = await mkMealType(messId);
    // "Latest change" is decided by created_at: set it, so two inserts in one millisecond cannot tie on random ids.
    let change = 0;
    const add = (s: string, e: string, from: string) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by, created_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::time, $5::time, $6::date, $7::uuid, now() + make_interval(secs => $8::int))`, randomUUID(), messId, type, s, e, from, userId, ++change);
    const at = async (date: string) => {
      const rows = await prisma.$queryRawUnsafe<{ s: string; e: string }[]>(
        `SELECT to_char(starts_at AT TIME ZONE 'UTC', 'HH24:MI') AS s, to_char(ends_at AT TIME ZONE 'UTC', 'HH24:MI') AS e FROM meal_window($1::uuid, $2::uuid, $3::date)`, messId, type, date);
      return rows.map((r) => `${r.s}-${r.e}`);
    };
    expect(await at("2999-06-01")).toEqual([]); // no window yet = no rows
    await add("12:00", "14:00", "2999-06-10");
    await add("12:30", "14:30", "2999-06-20");
    await add("13:00", "15:00", "2999-06-20"); // same effective date, changed again later
    expect(await at("2999-06-09")).toEqual([]);
    expect(await at("2999-06-10")).toEqual(["12:00-14:00"]);
    expect(await at("2999-06-19")).toEqual(["12:00-14:00"]);
    expect(await at("2999-06-20")).toEqual(["13:00-15:00"]);
    expect(await at("2999-12-31")).toEqual(["13:00-15:00"]);
  });

  it("another meal type's or another mess's window is never used", async () => {
    const a = await openWindow(900);
    const other = await mkMess("UTC");
    const otherType = await mkMealType(other, "Lunch", "LUNCH");
    const rows = await prisma.$queryRawUnsafe<unknown[]>(`SELECT * FROM meal_window($1::uuid, $2::uuid, $3::date)`, other, otherType, a.date);
    expect(rows).toEqual([]);
    const crossed = await prisma.$queryRawUnsafe<unknown[]>(`SELECT * FROM meal_window($1::uuid, $2::uuid, $3::date)`, other, a.mealTypeId, a.date);
    expect(crossed).toEqual([]);
  });

  it("a change is refused when the meal would already be locked under the NEW window", async () => {
    const w = await openWindow(900);
    // new start only 10 minutes away: its lock instant (start - 30 min) is already in the past
    const soon = new Date(Date.now() + 10 * 60_000);
    const hh = String(soon.getUTCHours()).padStart(2, "0"), mm = String(soon.getUTCMinutes()).padStart(2, "0");
    const mess = await mkMess("UTC");
    const type = await mkMealType(mess);
    const today = soon.toISOString().slice(0, 10);
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::time, '23:59:59', $5::date, $6::uuid)`,
      randomUUID(), mess, type, `${hh}:${mm}`, today, w.userId,
    )).rejects.toThrow(/SERVICE_WINDOW_EFFECTIVE_DATE.*new window/);
    expect(await count("meal_service_windows")).toBe(1); // only openWindow's own
  });

  it("a change is refused once the meal is locked under the CURRENT window (it cannot be reopened)", async () => {
    const w = await openWindow(3);
    await sleep(4600); // past the lock instant (the window start is rounded up to a whole second)
    const later = new Date(w.startsAt.getTime() + 4 * 3_600_000); // a much later start: would reopen the meal
    const [zoneRow] = await prisma.$queryRawUnsafe<{ time_zone: string }[]>(`SELECT time_zone FROM messes WHERE id = $1::uuid`, w.messId);
    expect(zoneRow).toBeDefined();
    const [shifted] = await prisma.$queryRawUnsafe<{ t: string }[]>(
      `SELECT to_char($1::timestamptz AT TIME ZONE $2, 'HH24:MI:SS') AS t`, later.toISOString(), zoneRow!.time_zone);
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::time, '23:59:59', $5::date, $6::uuid)`,
      randomUUID(), w.messId, w.mealTypeId, shifted!.t, w.date, w.userId,
    )).rejects.toThrow(/SERVICE_WINDOW_EFFECTIVE_DATE.*current window/);
    expect(await count("meal_service_windows")).toBe(1);
  }, 20_000);

  it("a change effective from a later date is accepted, and applies only from that date", async () => {
    const w = await openWindow(900);
    const [next] = await prisma.$queryRawUnsafe<{ d: string }[]>(`SELECT ($1::date + 3)::text AS d`, w.date);
    await prisma.$executeRawUnsafe(
      `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '08:00', '09:00', $4::date, $5::uuid)`, randomUUID(), w.messId, w.mealTypeId, next!.d, w.userId);
    const [today] = await prisma.$queryRawUnsafe<{ lock: string }[]>(`SELECT ${utcText("meal_lock_instant($1::uuid, $2::uuid, $3::date)")} AS lock`, w.messId, w.mealTypeId, w.date);
    expect(new Date(today!.lock).getTime()).toBe(w.lock.getTime()); // today's window is untouched
  });
});

// ── Time zones and daylight saving ───────────────────────────────────────────

describe("one time conversion (menu_local_instant): zones and daylight saving", () => {
  const instant = async (date: string, time: string, zone: string): Promise<string> => {
    const [row] = await prisma.$queryRawUnsafe<{ i: string }[]>(
      `SELECT to_char(menu_local_instant($1::date, $2::time, $3) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS i`, date, time, zone);
    return row!.i;
  };

  it("converts ordinary times exactly", async () => {
    expect(await instant("2026-12-07", "12:00", "UTC")).toBe("2026-12-07T12:00:00Z");
    expect(await instant("2026-12-07", "12:00", "Asia/Kolkata")).toBe("2026-12-07T06:30:00Z"); // UTC+5:30, no daylight saving
    expect(await instant("2026-07-07", "12:00", "Asia/Kolkata")).toBe("2026-07-07T06:30:00Z");
    expect(await instant("2026-12-08", "00:10", "Asia/Kolkata")).toBe("2026-12-07T18:40:00Z"); // service after midnight: previous UTC day
    expect(await instant("2026-12-07", "12:00", "America/New_York")).toBe("2026-12-07T17:00:00Z"); // EST
    expect(await instant("2026-07-07", "12:00", "America/New_York")).toBe("2026-07-07T16:00:00Z"); // EDT
  });

  it("daylight-saving GAP (nonexistent local time): moved forward by the gap, never an error", async () => {
    // New York 2027-03-14: 02:00 jumps to 03:00. 02:30 does not exist; PostgreSQL uses the pre-transition offset.
    expect(await instant("2027-03-14", "02:30", "America/New_York")).toBe("2027-03-14T07:30:00Z"); // = 03:30 EDT
    expect(await instant("2027-03-14", "03:30", "America/New_York")).toBe("2027-03-14T07:30:00Z");
    // London 2027-03-28: 01:00 jumps to 02:00.
    expect(await instant("2027-03-28", "01:30", "Europe/London")).toBe("2027-03-28T01:30:00Z"); // = 02:30 BST
  });

  it("daylight-saving FOLD (ambiguous local time): the later, standard-time occurrence", async () => {
    // New York 2027-11-07: 02:00 falls back to 01:00, so 01:30 happens twice; PostgreSQL picks standard time.
    expect(await instant("2027-11-07", "01:30", "America/New_York")).toBe("2027-11-07T06:30:00Z"); // 01:30 EST
    expect(await instant("2027-11-07", "00:30", "America/New_York")).toBe("2027-11-07T04:30:00Z"); // still EDT
    expect(await instant("2027-11-07", "03:30", "America/New_York")).toBe("2027-11-07T08:30:00Z"); // EST
  });

  it("a half-hour daylight-saving zone (Lord Howe) is converted correctly", async () => {
    // Lord Howe is UTC+10:30 in winter, UTC+11 in summer.
    expect(await instant("2026-07-07", "12:00", "Australia/Lord_Howe")).toBe("2026-07-07T01:30:00Z");
    expect(await instant("2026-12-07", "12:00", "Australia/Lord_Howe")).toBe("2026-12-07T01:00:00Z");
  });

  it("the lock instant is an ABSOLUTE 30 minutes before the start, across a daylight-saving jump", async () => {
    // Service 03:30 on New York's spring-forward morning: 03:30 EDT = 07:30Z; the lock is 07:00Z (03:00 EDT),
    // NOT 02:00-something local time arithmetic.
    const [row] = await prisma.$queryRawUnsafe<{ lock: string; local: string }[]>(
      `SELECT to_char((menu_local_instant('2027-03-14', '03:30', 'America/New_York') - menu_lock_lead()) AT TIME ZONE 'UTC', 'HH24:MI') AS lock,
              to_char((menu_local_instant('2027-03-14', '03:30', 'America/New_York') - menu_lock_lead()) AT TIME ZONE 'America/New_York', 'HH24:MI') AS local`);
    expect(row).toEqual({ lock: "07:00", local: "03:00" });
    // and the same service on an ordinary day: lock = 03:00 local
    const [normal] = await prisma.$queryRawUnsafe<{ local: string }[]>(
      `SELECT to_char((menu_local_instant('2027-03-20', '03:30', 'America/New_York') - menu_lock_lead()) AT TIME ZONE 'America/New_York', 'HH24:MI') AS local`);
    expect(normal!.local).toBe("03:00");
  });

  it("a meal_window in a daylight-saving zone follows the date, not a fixed offset", async () => {
    const messId = await mkMess("America/New_York");
    const userId = await mkUser();
    const type = await mkMealType(messId);
    const [soon] = await prisma.$queryRawUnsafe<{ d: string }[]>(`SELECT (current_date + 2)::text AS d`);
    await prisma.$executeRawUnsafe(
      `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '12:00', '14:00', $4::date, $5::uuid)`, randomUUID(), messId, type, soon!.d, userId);
    const rows = await prisma.$queryRawUnsafe<{ d: string; s: string }[]>(
      `SELECT d::text AS d, to_char(w.starts_at AT TIME ZONE 'UTC', 'HH24:MI') AS s
       FROM (VALUES ('2999-01-15'::date), ('2999-07-15'::date)) v(d), LATERAL meal_window($1::uuid, $2::uuid, v.d) w ORDER BY d`, messId, type);
    expect(rows.map((r) => [r.d, r.s])).toEqual([["2999-01-15", "17:00"], ["2999-07-15", "16:00"]]); // EST then EDT
  });
});

describe("the database lock rule agrees with the application's phase function", () => {
  it("for windows before, at and after the lock instant", async () => {
    for (const secondsUntilLock of [-5, 2, 600]) {
      // Windows must be inserted while the meal is still open, so build with a positive lead, then compare
      // the database's verdict with the TypeScript phase function at the same database instant.
      const w = await openWindow(Math.max(secondsUntilLock, 3));
      if (secondsUntilLock < 0) await sleep(4600);
      const [row] = await prisma.$queryRawUnsafe<{ now: string; open: boolean; starts: string; ends: string }[]>(
        `SELECT ${utcText("clock_timestamp()")} AS now,
                clock_timestamp() < meal_lock_instant($1::uuid, $2::uuid, $3::date) AS open,
                ${utcText("(meal_window($1::uuid, $2::uuid, $3::date)).starts_at")} AS starts,
                ${utcText("(meal_window($1::uuid, $2::uuid, $3::date)).ends_at")} AS ends`, w.messId, w.mealTypeId, w.date);
      const [starts, ends] = [new Date(row!.starts), new Date(row!.ends)];
      const phase = phaseAt(new Date(row!.now), { startsAt: starts, endsAt: ends });
      expect(row!.open).toBe(phase === "OPEN");
      expect(lockInstant(starts).getTime()).toBe(w.lock.getTime());
    }
  }, 30_000);
});

// ── The 30-minute lock, enforced by the database clock ───────────────────────

describe("the lock is enforced by the database", () => {
  it("allows a version before the lock instant and refuses one after it", async () => {
    const w = await openWindow(4);
    await publishTx({ ...w, version: 1 }); // before the lock: fine
    await publishTx({ ...w, version: 2, state: "WITHDRAWN" }); // withdrawing is also before-lock only
    await sleep(5500);
    await expect(publishTx({ ...w, version: 3 })).rejects.toThrow(/MENU_LOCKED/);
    await expect(publishTx({ ...w, version: 3, state: "WITHDRAWN" })).rejects.toThrow(/MENU_LOCKED/);
    expect(await count("published_meals")).toBe(2); // nothing leaked in, and the failed attempts left no publications behind
    expect(await count("menu_publications")).toBe(2);
  }, 20_000);

  it("a meal that was never published cannot get a first (late) publication after the lock", async () => {
    const w = await openWindow(3);
    await sleep(4600);
    await expect(publishTx({ ...w, version: 1 })).rejects.toThrow(/MENU_LOCKED/);
    expect(await count("published_meals")).toBe(0);
  }, 20_000);

  it("a transaction that STARTS before the lock but COMMITS after it is rejected (decided at commit)", async () => {
    const w = await openWindow(3);
    await expect(prisma.$transaction(async (tx) => {
      await publish(tx as unknown as Db, { ...w, version: 1 }); // inserted before the lock instant …
      await sleep(4600); // … but the transaction is still open when it passes
    }, { timeout: 20_000 })).rejects.toThrow(/MENU_LOCKED/);
    expect(await count("published_meals")).toBe(0);
    expect(await count("menu_publications")).toBe(0);
  }, 20_000);

  it("a meal type with no service window cannot be published at all", async () => {
    const messId = await mkMess("UTC");
    const userId = await mkUser();
    const mealTypeId = await mkMealType(messId);
    await expect(publishTx({ messId, userId, mealTypeId, date: "2999-01-01", version: 1 })).rejects.toThrow(/SERVICE_WINDOW_MISSING/);
  });

  it("another meal type's lock does not affect this one (locking is per meal)", async () => {
    const w = await openWindow(3);
    const dinner = await mkMealType(w.messId, "Dinner", "DINNER");
    // Dinner starts an hour after lunch, so its own lock instant is still about half an hour away
    const [later] = await prisma.$queryRawUnsafe<{ d: string; t: string }[]>(
      `SELECT to_char($1::timestamptz AT TIME ZONE m.time_zone, 'YYYY-MM-DD') AS d,
              to_char($1::timestamptz AT TIME ZONE m.time_zone, 'HH24:MI:SS') AS t
       FROM messes m WHERE m.id = $2::uuid`, new Date(w.startsAt.getTime() + 60 * 60_000).toISOString(), w.messId);
    await prisma.$executeRawUnsafe(
      `INSERT INTO meal_service_windows (id, mess_id, meal_type_id, starts_at, ends_at, effective_from, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::time, '23:59:59', $5::date, $6::uuid)`, randomUUID(), w.messId, dinner, later!.t, later!.d, w.userId);
    await sleep(4600); // lunch is now locked; dinner (starts 60 min after lunch) still has ~30 minutes before its lock
    await expect(publishTx({ ...w, version: 1 })).rejects.toThrow(/MENU_LOCKED/);
    await publishTx({ ...w, mealTypeId: dinner, date: later!.d, version: 1 });
  }, 20_000);
});

// ── Concurrency ──────────────────────────────────────────────────────────────

describe("concurrent publishing", () => {
  it("without any locking, simultaneous inserts of the same version: exactly one wins, no duplicates", async () => {
    const w = await openWindow(600);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => publishTx({ ...w, version: 1 })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(7);
    expect(await count("published_meals")).toBe(1);
    expect(await count("published_meal_items")).toBe(1);
  }, 20_000);

  it("with the mess-row lock (as the service will use), 8 publishers get versions 1..8: no gaps, no repeats", async () => {
    const w = await openWindow(600);
    const publishNext = () =>
      prisma.$transaction(async (tx) => {
        const db = tx as unknown as Db;
        await db.$queryRawUnsafe(`SELECT id FROM messes WHERE id = $1::uuid FOR UPDATE`, w.messId);
        const [row] = await db.$queryRawUnsafe<{ v: number | null }[]>(
          `SELECT max(version) AS v FROM published_meals WHERE mess_id = $1::uuid AND date = $2::date AND meal_type_id = $3::uuid`, w.messId, w.date, w.mealTypeId);
        const version = (row?.v ?? 0) + 1;
        await publish(db, { ...w, version });
        return version;
      });
    const versions = await Promise.all(Array.from({ length: 8 }, publishNext));
    expect([...versions].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(await count("published_meals")).toBe(8);
    const rows = await prisma.$queryRawUnsafe<{ version: number; previous_version: number | null }[]>(`SELECT version, previous_version FROM published_meals ORDER BY version`);
    expect(rows.map((r) => [r.version, r.previous_version])).toEqual([[1, null], [2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [7, 6], [8, 7]]);
  }, 30_000);

  it("RACING THE LOCK INSTANT: no version is ever committed at or after it, and none is lost before it", async () => {
    const w = await openWindow(4); // locks in about four seconds
    interface Outcome { startedAt: number; ok: boolean; reason?: string }
    const outcomes: Outcome[] = [];
    const stopAt = Date.now() + 8000;

    const worker = async () => {
      while (Date.now() < stopAt) {
        const startedAt = Date.now();
        try {
          await prisma.$transaction(async (tx) => {
            const db = tx as unknown as Db;
            await db.$queryRawUnsafe(`SELECT id FROM messes WHERE id = $1::uuid FOR UPDATE`, w.messId);
            const [row] = await db.$queryRawUnsafe<{ v: number | null }[]>(
              `SELECT max(version) AS v FROM published_meals WHERE mess_id = $1::uuid AND date = $2::date AND meal_type_id = $3::uuid`, w.messId, w.date, w.mealTypeId);
            await publish(db, { ...w, version: (row?.v ?? 0) + 1 });
          });
          outcomes.push({ startedAt, ok: true });
        } catch (err) {
          outcomes.push({ startedAt, ok: false, reason: /MENU_LOCKED/.test(String(err)) ? "MENU_LOCKED" : String(err).slice(0, 200) });
        }
        await sleep(40);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));

    const committedRows = await prisma.$queryRawUnsafe<{ version: number; created_at: string }[]>(`SELECT version, ${utcText("created_at")} AS created_at FROM published_meals ORDER BY version`);
    const committed = committedRows.map((r) => ({ version: r.version, created_at: new Date(r.created_at) }));
    // 1. no committed version was created at or after the lock instant
    for (const row of committed) expect(row.created_at.getTime()).toBeLessThan(w.lock.getTime());
    // 2. versions are contiguous: no gaps, no repeats
    expect(committed.map((r) => r.version)).toEqual(committed.map((_, i) => i + 1));
    // 3. everything that succeeded is in the table, and nothing failed for any reason other than the lock
    expect(outcomes.filter((o) => o.ok)).toHaveLength(committed.length);
    expect(outcomes.filter((o) => !o.ok && o.reason !== "MENU_LOCKED")).toEqual([]);
    // 4. the race really straddled the instant: some attempts won before it, some were refused after it
    expect(committed.length).toBeGreaterThan(0);
    expect(outcomes.filter((o) => !o.ok).length).toBeGreaterThan(0);
    // 5. every attempt that began after the lock (with margin) was refused
    for (const o of outcomes.filter((o) => o.startedAt > w.lock.getTime() + 500)) expect(o.ok).toBe(false);
  }, 30_000);
});

// ── Atomicity ────────────────────────────────────────────────────────────────

describe("rollback on intentional failure", () => {
  it("a range publication that fails partway leaves no publication, version or item behind", async () => {
    const w = await openWindow(900);
    const dinner = await mkMealType(w.messId, "Dinner", "DINNER"); // has no window: cannot be published
    await expect(prisma.$transaction(async (tx) => {
      const db = tx as unknown as Db;
      await publish(db, { ...w, version: 1 }); // lunch succeeds …
      await publish(db, { ...w, mealTypeId: dinner, version: 1 }); // … dinner fails at commit
    })).rejects.toThrow(/SERVICE_WINDOW_MISSING/);
    expect(await count("menu_publications")).toBe(0);
    expect(await count("published_meals")).toBe(0);
    expect(await count("published_meal_items")).toBe(0);
  });

  it("an application error after the inserts (like a failed audit write) rolls everything back", async () => {
    const w = await openWindow(900);
    await expect(prisma.$transaction(async (tx) => {
      await publish(tx as unknown as Db, { ...w, version: 1, items: ["Dal", "Rice", "Roti"] });
      throw new Error("audit write failed");
    })).rejects.toThrow("audit write failed");
    expect(await count("menu_publications")).toBe(0);
    expect(await count("published_meals")).toBe(0);
    expect(await count("published_meal_items")).toBe(0);
    await publishTx({ ...w, version: 1 }); // and the slot is still free: version 1 can still be published
    expect(await count("published_meals")).toBe(1);
  });
});
