import type { DefaultMealTypeKey } from "@aaharvatika/shared";

/**
 * The meal types every mess starts with. No snacks: anything else is a custom type the messwala adds.
 * Leaf module (no imports from services) so `createMess`, the seed and the migration's backfill agree.
 */
export const DEFAULT_MEAL_TYPES: readonly { name: string; defaultKey: DefaultMealTypeKey; sortOrder: number }[] = [
  { name: "Breakfast", defaultKey: "BREAKFAST", sortOrder: 1 },
  { name: "Lunch", defaultKey: "LUNCH", sortOrder: 2 },
  { name: "Dinner", defaultKey: "DINNER", sortOrder: 3 },
];
