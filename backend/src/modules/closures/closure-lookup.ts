import type { ClosureKind } from "@aaharvatika/shared";
import type { Closure, ClosureDb, ClosureLookup } from "../menus/closures.js";

/**
 * The real ClosureLookup (Batch B): one query of the SQL function mess_closed_meals — the single source of truth also
 * used by billing settlement — folded into one Closure per date for menus, passes, scanning and the kitchen.
 *
 * Per date: `mealTypeIds` = every closed meal type; `wholeDay` = every ACTIVE meal type is closed; `kind` = the most
 * significant kind present (EMERGENCY, then HOLIDAY, then WEEKLY_OFF); `reason` = the distinct reasons joined.
 */
const RANK: Record<ClosureKind, number> = { EMERGENCY: 0, HOLIDAY: 1, WEEKLY_OFF: 2 };

export function createClosureLookup(defaultDb: ClosureDb): ClosureLookup {
  return {
    async forDates(messId, dates, db) {
      const result = new Map<string, Closure>();
      if (dates.length === 0) return result;
      const sorted = [...dates].sort();
      const from = sorted[0]!;
      const to = sorted[sorted.length - 1]!;
      const wanted = new Set(dates);
      const rows = await (db ?? defaultDb).$queryRaw<{ date: string; meal_type_id: string; kind: ClosureKind; reason: string; active: boolean }[]>`
        SELECT to_char(c.date, 'YYYY-MM-DD') AS date, c.meal_type_id::text AS meal_type_id, c.kind::text AS kind, c.reason,
               (t.archived_at IS NULL) AS active
          FROM mess_closed_meals(${messId}::uuid, ${from}::date, ${to}::date) c
          JOIN meal_types t ON t.mess_id = ${messId}::uuid AND t.id = c.meal_type_id`;
      const activeTypes = await (db ?? defaultDb).$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM meal_types WHERE mess_id = ${messId}::uuid AND archived_at IS NULL`;
      const activeCount = activeTypes[0]?.n ?? 0;
      const byDate = new Map<string, typeof rows>();
      for (const r of rows) if (wanted.has(r.date)) byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
      for (const [date, list] of byDate) {
        const kind = list.map((r) => r.kind).sort((a, b) => RANK[a] - RANK[b])[0]!;
        const activeClosed = list.filter((r) => r.active).length;
        result.set(date, {
          kind,
          wholeDay: activeCount > 0 && activeClosed >= activeCount,
          mealTypeIds: list.map((r) => r.meal_type_id),
          reason: [...new Set(list.map((r) => r.reason))].join("; "),
        });
      }
      return result;
    },
  };
}
