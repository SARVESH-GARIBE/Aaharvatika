const base = (messId: string) => `/m/${encodeURIComponent(messId)}/collections`;

/** The messwala's collection history; date and meal live in the address. */
export function collectionsPath(messId: string, filter: { date?: string; mealTypeId?: string } = {}): string {
  const params = new URLSearchParams();
  if (filter.date) params.set("date", filter.date);
  if (filter.mealTypeId) params.set("meal", filter.mealTypeId);
  const q = params.toString();
  return `${base(messId)}${q ? `?${q}` : ""}`;
}

export const collectionPath = (messId: string, collectionId: string) => `${base(messId)}/${encodeURIComponent(collectionId)}`;

export const KITCHEN_COLLECT_PATH = "/kitchen/collect";
