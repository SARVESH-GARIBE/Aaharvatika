import type { MenuItemResponse } from "@aaharvatika/shared";

/** One item per line. A name that was already there keeps its description and note. */
export function parseItems(text: string, existing: MenuItemResponse[]): { name: string; description: string | null; note: string | null }[] {
  const byName = new Map(existing.map((i) => [i.name.toLocaleLowerCase("en"), i]));
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((name) => {
      const old = byName.get(name.toLocaleLowerCase("en"));
      return { name, description: old?.description ?? null, note: old?.note ?? null };
    });
}
export const itemsText = (items: MenuItemResponse[]) => items.map((i) => i.name).join("\n");
