import type { Prisma } from "../../generated/prisma/client.js";
import { dayMealKey, type StoredVersion } from "./domain/days.js";
import { parseStoredItems } from "./domain/templates.js";
import type { MealContent, ServiceWindow, TemplateMealRow } from "./domain/types.js";

/**
 * Range reads shared by the day / calendar views, preview, publish, withdraw and the published-menu
 * reader, so every one of them sees windows, versions and content the same way. Instants leave the
 * database as explicit UTC text (never a bare timestamptz: see `readClock`). All are scoped by mess.
 */
export const UTC_FORMAT = `YYYY-MM-DD"T"HH24:MI:SS.MS"Z"`;

type Raw = Pick<Prisma.TransactionClient, "$queryRaw">;

export const toDbDate = (date: string): Date => new Date(`${date}T00:00:00.000Z`);
export const fromDbDate = (value: Date): string => value.toISOString().slice(0, 10);

/**
 * The service window, as instants, of every meal type of the mess on every date in [from, to], from the
 * one SQL function `meal_window`. `activeOnly` leaves out archived meal types.
 */
export async function windowsOf(db: Raw, messId: string, from: string, to: string, activeOnly = true): Promise<Map<string, ServiceWindow>> {
  const rows = await db.$queryRaw<{ date: string; mealTypeId: string; startsAt: string; endsAt: string }[]>`
    SELECT to_char(g.d, 'YYYY-MM-DD') AS date, mt.id::text AS "mealTypeId",
           to_char(w.starts_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS "startsAt",
           to_char(w.ends_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS "endsAt"
    FROM generate_series(${from}::date, ${to}::date, interval '1 day') AS g(d)
    CROSS JOIN meal_types mt
    CROSS JOIN LATERAL meal_window(mt.mess_id, mt.id, g.d::date) w
    WHERE mt.mess_id = ${messId}::uuid AND (NOT ${activeOnly}::boolean OR mt.archived_at IS NULL)`;
  return new Map(rows.map((r) => [dayMealKey(r.date, r.mealTypeId), { startsAt: new Date(r.startsAt), endsAt: new Date(r.endsAt) }]));
}

export interface CurrentVersionRow extends StoredVersion {
  id: string;
}

/** The highest version of every published meal of the mess in [from, to] (withdrawn ones included). */
export async function versionsOf(db: Raw, messId: string, from: string, to: string): Promise<Map<string, CurrentVersionRow>> {
  const rows = await db.$queryRaw<
    { id: string; date: string; mealTypeId: string; version: number; state: "PUBLISHED" | "WITHDRAWN"; contentHash: string; publishedAt: string }[]
  >`
    SELECT DISTINCT ON (date, meal_type_id)
           id::text AS id, to_char(date, 'YYYY-MM-DD') AS date, meal_type_id::text AS "mealTypeId", version, state::text AS state,
           content_hash AS "contentHash", to_char(created_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS "publishedAt"
    FROM published_meals
    WHERE mess_id = ${messId}::uuid AND date BETWEEN ${from}::date AND ${to}::date
    ORDER BY date, meal_type_id, version DESC`;
  return new Map(
    rows.map((r) => [
      dayMealKey(r.date, r.mealTypeId),
      { id: r.id, version: r.version, state: r.state, contentHash: r.contentHash, publishedAt: new Date(r.publishedAt) },
    ]),
  );
}

/** The content (note and items in order) of the given published meals, keyed by published meal id. */
export async function publishedContentOf(
  db: Pick<Prisma.TransactionClient, "publishedMeal">,
  messId: string,
  ids: readonly string[],
): Promise<Map<string, MealContent>> {
  if (ids.length === 0) return new Map();
  const rows = await db.publishedMeal.findMany({
    where: { messId, id: { in: [...ids] } },
    select: { id: true, note: true, items: { select: { name: true, description: true, note: true }, orderBy: { position: "asc" } } },
  });
  return new Map(rows.map((r) => [r.id, { note: r.note, items: r.items }]));
}

/** The grid of one template of the mess, in the resolver's shape. */
export async function templateRowsOf(db: Pick<Prisma.TransactionClient, "menuTemplateMeal">, messId: string, templateId: string): Promise<TemplateMealRow[]> {
  const cells = await db.menuTemplateMeal.findMany({
    where: { messId, templateId },
    select: { weekday: true, mealTypeId: true, note: true, items: true },
  });
  return cells.map((c) => ({ weekday: c.weekday, mealTypeId: c.mealTypeId, content: { note: c.note, items: parseStoredItems(c.items) } }));
}
