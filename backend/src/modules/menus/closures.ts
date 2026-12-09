import type { ClosureKind } from "@aaharvatika/shared";

/**
 * Closed days (holidays, weekly offs, emergencies) are OWNED by the Closures feature (modules/closures, Batch B);
 * menus, passes, scanning and the kitchen only ask through this port. A closure is never copied into a published
 * snapshot: preview and publish decide with it, and reads attach the LIVE closure for each date.
 */
export interface Closure {
  kind: ClosureKind;
  /** Every active meal type of the date is closed. */
  wholeDay: boolean;
  /** The closed meal types (all of them for a whole day). Publishing never publishes a closed meal. */
  mealTypeIds?: readonly string[];
  reason?: string | null;
}

/** Anything that can run a raw query: the PrismaClient or an open transaction (to read under its locks). */
export interface ClosureDb {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

export interface ClosureLookup {
  /**
   * Closures for the given dates of ONE mess; a date with no entry is open. Pass the caller's transaction as `db`
   * so the answer is read under its locks (closures are written holding the month's period lock exclusive).
   */
  forDates(messId: string, dates: readonly string[], db?: ClosureDb): Promise<Map<string, Closure>>;
}

/** Every day open: for unit tests of code that has no database. The application uses the database lookup. */
export const noClosures: ClosureLookup = {
  forDates: async () => new Map(),
};
