export const menusPath = (messId: string, from?: string) =>
  `/m/${encodeURIComponent(messId)}/menus${from ? `?from=${encodeURIComponent(from)}` : ""}`;
export const menuDayPath = (messId: string, date: string) => `/m/${encodeURIComponent(messId)}/menus/days/${encodeURIComponent(date)}`;
