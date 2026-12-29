import type { NotificationScope } from "./notifications.api";

/**
 * The server sends an in-app path in the web's words (/m/<messId>/billing/accounts/<id>, /kitchen/qr, /trip/<id>). The
 * phone's screens are laid out differently, so each path is translated here, and only for the role that is looking at it:
 *
 *   KITCHEN_STAFF   /kitchen/qr, /kitchen/menu, /kitchen/today
 *   DELIVERY_PARTNER /trip/<uuid>
 *   MESSWALA        /m/<this mess>/{billing/accounts/<uuid>, billing/cycles/<uuid>, students[/<uuid>],
 *                   menus/publications/<id>, shortages}
 *
 * Anything else returns null and the notification simply has no Open button: a missing, malformed, stale, unknown,
 * another-role or another-mess link can never send the app somewhere it should not go. The screens' own role guards
 * remain the second line of defence.
 *
 * Web-only on purpose (no Android screen yet): /m/<mess>/meal-requests and /m/<mess>/closures.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const re = (s: string) => new RegExp(`^${s}$`, "i");

const KITCHEN: Record<string, string> = { "/kitchen/qr": "/kitchen-station-qr", "/kitchen/menu": "/kitchen-menu", "/kitchen/today": "/kitchen-today" };
const TRIP = re(`/trip/(${UUID})`);
const OWNER_LINK = re("/m/([^/?#]+)/(.+)");
const OWNER_ROUTES: { match: RegExp; to: (m: RegExpExecArray) => string }[] = [
  { match: re(`billing/accounts/(${UUID})`), to: (m) => `/billing/account/${m[1]}` },
  { match: re(`billing/cycles/(${UUID})`), to: (m) => `/billing/cycles/${m[1]}` },
  { match: re(`students/(${UUID})`), to: (m) => `/students/${m[1]}` },
  { match: re("students"), to: () => "/students" },
  { match: re("menus/publications/[^/?#]+"), to: () => "/menu" },
  { match: re("shortages"), to: () => "/shortages" },
];

export function screenFor(link: string | null | undefined, scope: NotificationScope): string | null {
  if (typeof link !== "string" || link.length === 0 || link.length > 300) return null;
  if (scope.kind === "kitchen") return KITCHEN[link] ?? null;
  if (scope.kind === "partner") {
    const trip = TRIP.exec(link);
    return trip ? `/trip/${trip[1]!.toLowerCase()}` : null;
  }
  const owner = OWNER_LINK.exec(link);
  if (!owner || owner[1]!.toLowerCase() !== scope.messId.toLowerCase()) return null; // another mess: never followed
  const rest = owner[2]!;
  for (const r of OWNER_ROUTES) {
    const m = r.match.exec(rest);
    if (m) return r.to(m);
  }
  return null;
}
