/**
 * Service-window timeline rules, as pure functions (no clock, no database).
 *
 * A window row says "from date E, this meal type is served between these LOCAL times". For one meal type
 * the rows form a timeline: the row with the greatest `effectiveFrom ≤ D` applies on D, and among rows
 * sharing an `effectiveFrom` the most recently created wins (the others are superseded, never deleted).
 * Dates are `YYYY-MM-DD` and times `HH:mm` or `HH:mm:ss`; both compare correctly as plain strings
 * (dates) or via `timeSeconds` (times). Nothing here converts local times to instants: that is the
 * database's job (`meal_window`), so every layer agrees on daylight-saving behaviour.
 */

export interface WindowRow {
  id: string;
  mealTypeId: string;
  startsAt: string;
  endsAt: string;
  effectiveFrom: string;
  createdAt: Date;
}

/** The dates over which one row is the one in force: `[from, until)`; `until` null = no later change. */
export interface WindowSegment {
  windowId: string;
  mealTypeId: string;
  from: string;
  until: string | null;
  startsAt: string;
  endsAt: string;
}

export function timeSeconds(value: string): number {
  const [h = "0", m = "0", s = "0"] = value.split(":");
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

/** Two same-day time ranges overlap when each starts before the other ends. Touching ends do not overlap. */
export function timesOverlap(a: { startsAt: string; endsAt: string }, b: { startsAt: string; endsAt: string }): boolean {
  return timeSeconds(a.startsAt) < timeSeconds(b.endsAt) && timeSeconds(b.startsAt) < timeSeconds(a.endsAt);
}

/** `[from, until)` ranges (null = open-ended) that share at least one date. */
export function datesOverlap(
  a: { from: string; until: string | null },
  b: { from: string; until: string | null },
): boolean {
  const aEndsAfterBStarts = a.until === null || a.until > b.from;
  const bEndsAfterAStarts = b.until === null || b.until > a.from;
  return aEndsAfterBStarts && bEndsAfterAStarts;
}

/** Turns ONE meal type's rows into the segments in force, oldest first. Superseded rows have no segment. */
export function segmentsOf(rows: readonly WindowRow[]): WindowSegment[] {
  const sorted = [...rows].sort(
    (a, b) =>
      a.effectiveFrom.localeCompare(b.effectiveFrom) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  // Of the rows sharing an effective date only the last one counts.
  const winners: WindowRow[] = [];
  for (const row of sorted) {
    const last = winners[winners.length - 1];
    if (last && last.effectiveFrom === row.effectiveFrom) winners[winners.length - 1] = row;
    else winners.push(row);
  }
  return winners.map((row, index) => ({
    windowId: row.id,
    mealTypeId: row.mealTypeId,
    from: row.effectiveFrom,
    until: winners[index + 1]?.effectiveFrom ?? null,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
  }));
}

/** Segments of every meal type in `rows`, grouped by meal type. */
export function segmentsByMealType(rows: readonly WindowRow[]): Map<string, WindowSegment[]> {
  const grouped = new Map<string, WindowRow[]>();
  for (const row of rows) grouped.set(row.mealTypeId, [...(grouped.get(row.mealTypeId) ?? []), row]);
  return new Map([...grouped].map(([mealTypeId, group]) => [mealTypeId, segmentsOf(group)]));
}

/** The segment in force on `date`, or null (no window yet: the meal type cannot be published). */
export function segmentOn(segments: readonly WindowSegment[], date: string): WindowSegment | null {
  return segments.find((s) => s.from <= date && (s.until === null || s.until > date)) ?? null;
}

export interface OverlapConflict {
  mealTypeId: string;
  startsAt: string;
  endsAt: string;
  /** First date on which the two windows would collide. */
  from: string;
}

function firstConflict(
  mine: { from: string; until: string | null; startsAt: string; endsAt: string },
  othersByType: ReadonlyMap<string, readonly WindowSegment[]>,
  skipMealTypeId: string,
): OverlapConflict | null {
  let found: OverlapConflict | null = null;
  for (const [mealTypeId, segments] of othersByType) {
    if (mealTypeId === skipMealTypeId) continue;
    for (const other of segments) {
      if (!datesOverlap(mine, other) || !timesOverlap(mine, other)) continue;
      const from = mine.from > other.from ? mine.from : other.from;
      if (!found || from < found.from) found = { mealTypeId, startsAt: other.startsAt, endsAt: other.endsAt, from };
    }
  }
  return found;
}

/**
 * May this new window be added without two DIFFERENT meal types being served at overlapping times on
 * any date? `rows` are the existing rows of the mess's other ACTIVE meal types (archived types are not
 * served, so they never block). The candidate applies from its effective date until the next later
 * change of its OWN meal type; only that span is checked, because everything outside it is unchanged
 * and was valid already. Back-to-back windows (one ends exactly when the next starts) are allowed.
 */
export function findWindowOverlap(input: {
  candidate: { mealTypeId: string; startsAt: string; endsAt: string; effectiveFrom: string };
  ownRows: readonly WindowRow[];
  otherActiveRows: readonly WindowRow[];
}): OverlapConflict | null {
  const { candidate } = input;
  const later = input.ownRows
    .map((r) => r.effectiveFrom)
    .filter((d) => d > candidate.effectiveFrom)
    .sort()[0];
  const mine = {
    from: candidate.effectiveFrom,
    until: later ?? null,
    startsAt: candidate.startsAt,
    endsAt: candidate.endsAt,
  };
  return firstConflict(mine, segmentsByMealType(input.otherActiveRows), candidate.mealTypeId);
}

/**
 * Bringing an archived meal type back re-activates every window of it that still applies on or after
 * `fromDate` (the business date): none of them may collide with another active type.
 */
export function findRestoreOverlap(input: {
  mealTypeId: string;
  ownRows: readonly WindowRow[];
  otherActiveRows: readonly WindowRow[];
  fromDate: string;
}): OverlapConflict | null {
  const others = segmentsByMealType(input.otherActiveRows);
  for (const segment of segmentsOf(input.ownRows)) {
    if (segment.until !== null && segment.until <= input.fromDate) continue; // already in the past
    const clipped = { ...segment, from: segment.from < input.fromDate ? input.fromDate : segment.from };
    const conflict = firstConflict(clipped, others, input.mealTypeId);
    if (conflict) return conflict;
  }
  return null;
}
