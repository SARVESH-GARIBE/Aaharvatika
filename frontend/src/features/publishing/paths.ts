const menus = (messId: string) => `/m/${encodeURIComponent(messId)}/menus`;
const range = (from?: string, to?: string) => {
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const text = params.toString();
  return text ? `?${text}` : "";
};

export const publishPath = (messId: string, from?: string, to?: string) => `${menus(messId)}/publish${range(from, to)}`;
export const withdrawPath = (messId: string, from?: string, to?: string) => `${menus(messId)}/withdraw${range(from, to)}`;
export const publicationsPath = (messId: string, page?: number) => `${menus(messId)}/publications${page && page > 1 ? `?page=${page}` : ""}`;
export const publicationPath = (messId: string, id: string) => `${menus(messId)}/publications/${encodeURIComponent(id)}`;
export const mealHistoryPath = (messId: string, date: string, mealTypeId: string, version?: number) =>
  `${menus(messId)}/history/${encodeURIComponent(date)}/${encodeURIComponent(mealTypeId)}${version ? `/${version}` : ""}`;
