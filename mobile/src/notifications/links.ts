import type { Href } from "expo-router";

/** The app screen for a notification's website path, or null when the app has no screen for it. */
export function appHref(link: string | null): Href | null {
  if (!link) return null;
  if (link === "/kitchen/today") return "/kitchen-today";
  const m = /^\/m\/([^/]+)\/(.+)$/.exec(link);
  if (!m) return null;
  const [, messId, rest] = m as unknown as [string, string, string];
  const [page, a, b] = rest.split("/");
  if (page === "students") return a ? { pathname: "/students/[studentId]", params: { studentId: a, messId } } : "/students";
  if (page === "shortages") return "/shortages";
  if (page === "meal-requests") return "/meal-requests";
  if (page === "closures") return "/closures";
  if (page === "menus" || page === "menu") return "/menu";
  if (page === "inventory") return "/inventory";
  if (page === "delivery") return a ? { pathname: "/deliveries/[tripId]", params: { tripId: a, messId } } : "/deliveries";
  if (page === "billing" && a === "accounts" && b) return { pathname: "/billing/account/[memberId]", params: { memberId: b, messId } };
  if (page === "billing" && a === "cycles" && b) return { pathname: "/billing/cycles/[cycleId]", params: { cycleId: b, messId } };
  if (page === "billing" && a === "platform") return "/billing/aaharvatika-fee";
  if (page === "billing") return "/billing";
  return null;
}
